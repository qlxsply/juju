param(
    [Parameter(Mandatory = $true, Position = 0)]
    [string]$Tag
)

$ErrorActionPreference = "Stop"
$root = Split-Path -Parent $PSScriptRoot

function Invoke-Checked {
    param(
        [Parameter(Mandatory = $true)][string]$Command,
        [string[]]$CommandArgs = @()
    )
    & $Command @CommandArgs
    if ($LASTEXITCODE -ne 0) {
        throw "$Command exited with code $LASTEXITCODE."
    }
}

if ($env:OS -ne "Windows_NT") {
    throw "本地预发布仅支持 Windows。"
}

$version = & node (Join-Path $root "scripts/release-version.mjs") $Tag
if ($LASTEXITCODE -ne 0 -or !$version) {
    throw "发布标签无效，请使用 juju_v1.2.3 格式。"
}

$revision = & git -C $root rev-parse --verify "HEAD^{commit}"
if ($LASTEXITCODE -ne 0) { throw "无法读取当前 Git 提交。" }
# The running driver must match the code archived below. Otherwise it may call
# helpers or tests that do not exist in HEAD, or validate a different release.
& git -C $root diff --quiet $revision -- scripts/preflight-release.ps1
if ($LASTEXITCODE -eq 1) {
    throw "预发布脚本与 HEAD 不一致（包括已暂存或未暂存的修改）。请先提交预发布脚本及其依赖，再运行检查；检查只使用 HEAD。"
}
if ($LASTEXITCODE -ne 0) { throw "无法比较预发布脚本与 HEAD。" }
foreach ($required in @("scripts/tauri-empty-password.mjs", "scripts/tauri-empty-password.test.mjs", "scripts/preflight-release.test.mjs")) {
    & git -C $root cat-file -e "${revision}:$required" 2>$null
    if ($LASTEXITCODE -ne 0) {
        throw "HEAD 缺少预发布所需文件：$required。请先提交相关文件后再运行检查。"
    }
}
$changes = & git -C $root status --porcelain
if ($LASTEXITCODE -ne 0) { throw "无法读取 Git 工作区状态。" }
if ($changes) {
    Write-Warning "工作区存在未提交的更改；本次仅检查 HEAD 提交，不包含这些更改。"
}

$workspace = Join-Path ([System.IO.Path]::GetTempPath()) ("juju-preflight-" + [guid]::NewGuid().ToString("N"))
$source = Join-Path $workspace "source"
$archive = Join-Path $workspace "source.tar"
$privateKey = Join-Path $workspace "temporary-signing.key"
$probe = Join-Path $workspace "signing-probe"
$config = Join-Path $workspace "tauri-preflight.json"
New-Item -ItemType Directory -Path $source | Out-Null

Write-Host "本地预发布：$Tag，提交 $revision"
Write-Host "独立工作目录：$workspace"
Write-Warning "仅使用临时测试密钥。生成的安装包、签名和更新清单不能发布或用于正式更新。"

Push-Location $source
try {
    Invoke-Checked "git" @("-C", $root, "archive", "--format=tar", "--output=$archive", $revision)
    Invoke-Checked "tar" @("-xf", $archive, "-C", $source)

    # The snapshot is disposable; never inherit a developer's official signing credentials.
    $env:CI = "true"
    $env:CARGO_BUILD_JOBS = "1"
    $env:juju_RELEASE_SOURCEMAP = "1"
    Remove-Item Env:TAURI_SIGNING_PRIVATE_KEY -ErrorAction SilentlyContinue
    Remove-Item Env:TAURI_SIGNING_PRIVATE_KEY_PASSWORD -ErrorAction SilentlyContinue
    Remove-Item Env:TAURI_SIGNING_PRIVATE_KEY_PATH -ErrorAction SilentlyContinue

    Write-Host "`n[1/7] 安装锁定的前端依赖并设置发布版本"
    Invoke-Checked "pnpm" @("install", "--frozen-lockfile")
    Invoke-Checked "node" @("scripts/apply-release-version.mjs", $Tag)

    Write-Host "`n[2/7] 前端检查与发布脚本测试"
    Invoke-Checked "pnpm" @("lint")
    Invoke-Checked "node" @("--test", "scripts/tool-close.test.mjs", "scripts/tool-order.test.mjs", "scripts/launcher-focus.test.mjs", "scripts/release-version.test.mjs", "scripts/apply-release-version.test.mjs", "scripts/archive-release-dist.test.mjs", "scripts/create-update-manifest.test.mjs", "scripts/prepare-release-config.test.mjs", "scripts/normalize-installer-name.test.mjs", "scripts/tauri-empty-password.test.mjs", "scripts/preflight-release.test.mjs")

    Write-Host "`n[3/7] Rust 测试"
    Invoke-Checked "cargo" @("test", "--manifest-path", "src-tauri/Cargo.toml", "--lib", "-j", "1")
    Invoke-Checked "cargo" @("test", "--manifest-path", "src-tauri/Cargo.toml", "--example", "verify_release", "-j", "1")

    Write-Host "`n[4/7] 生成临时密钥并校验签名"
    $keyOutput = Join-Path $workspace "key-generator.stdout"
    $keyError = Join-Path $workspace "key-generator.stderr"
    try {
        $generator = Start-Process -FilePath "node" -ArgumentList @(
            "`"$(Join-Path $source 'node_modules/@tauri-apps/cli/tauri.js')`"",
            "signer", "generate", "--ci", "--write-keys", "`"$privateKey`""
        ) -WorkingDirectory $source -NoNewWindow -Wait -PassThru `
            -RedirectStandardOutput $keyOutput -RedirectStandardError $keyError
        if ($generator.ExitCode -ne 0) { throw "无法生成临时测试密钥。" }
    }
    finally {
        Remove-Item -LiteralPath $keyOutput, $keyError -ErrorAction SilentlyContinue
    }
    $env:TAURI_SIGNING_PRIVATE_KEY = [System.IO.File]::ReadAllText($privateKey)
    Copy-Item -LiteralPath "$privateKey.pub" -Destination (Join-Path $source "juju.key.pub") -Force
    Invoke-Checked "node" @("scripts/prepare-release-config.mjs", $config)
    [System.IO.File]::WriteAllText($probe, "juju release signing preflight")
    Invoke-Checked "node" @("scripts/tauri-empty-password.mjs", "signer", "sign", "--app-version", $version, $probe)
    Invoke-Checked "cargo" @("run", "--manifest-path", "src-tauri/Cargo.toml", "--example", "verify_release", "--", $probe, "$probe.sig", $version)

    Write-Host "`n[5/7] 构建测试签名的 NSIS 安装包"
    Invoke-Checked "node" @("scripts/tauri-empty-password.mjs", "build", "--target", "x86_64-pc-windows-msvc", "--bundles", "nsis", "--config", $config)

    Write-Host "`n[6/7] 校验安装包、签名及更新清单"
    Invoke-Checked "node" @("scripts/normalize-installer-name.mjs", "src-tauri/target/x86_64-pc-windows-msvc/release/bundle/nsis", $Tag)
    $installer = Join-Path $source "src-tauri/target/x86_64-pc-windows-msvc/release/bundle/nsis/juju_${version}_x64-setup.exe"
    $signature = "$installer.sig"
    if (!(Test-Path -LiteralPath $installer -PathType Leaf) -or !(Test-Path -LiteralPath $signature -PathType Leaf)) {
        throw "缺少安装包或签名文件。"
    }
    Invoke-Checked "cargo" @("run", "--manifest-path", "src-tauri/Cargo.toml", "--example", "verify_release", "--", $installer, $signature, $version)
    Invoke-Checked "node" @("scripts/create-update-manifest.mjs", $Tag, $installer, $signature, "artifacts/latest.json")

    Write-Host "`n[7/7] 检查并归档前端构建产物"
    $frontend = Join-Path $source "artifacts/frontend-dist"
    if (!(Test-Path -LiteralPath $frontend -PathType Container)) { throw "缺少前端归档目录。" }
    $frontendArchive = Join-Path $source "artifacts/juju_v${version}_frontend-dist-and-sourcemaps.zip"
    Compress-Archive -Path (Join-Path $frontend "*") -DestinationPath $frontendArchive
    Copy-Item -LiteralPath $installer, $signature -Destination (Join-Path $source "artifacts")
    [System.IO.File]::WriteAllText((Join-Path $source "artifacts/LOCAL-TEST-ONLY.txt"), "Test-signed artifacts; do not publish or use for production updates.`nCommit: $revision`nTag: $Tag`n")
    Write-Host "`n预发布检查通过。测试产物：$(Join-Path $source 'artifacts')"
    Write-Warning "这些产物使用临时测试密钥签名，不能用于正式发布。"
}
finally {
    Remove-Item Env:TAURI_SIGNING_PRIVATE_KEY -ErrorAction SilentlyContinue
    Remove-Item Env:TAURI_SIGNING_PRIVATE_KEY_PASSWORD -ErrorAction SilentlyContinue
    Remove-Item -LiteralPath $privateKey -ErrorAction SilentlyContinue
    Pop-Location
}
