fn main() {
    println!("cargo:rerun-if-changed=capabilities");
    println!("cargo:rerun-if-changed=../src/tools");
    println!("cargo:rerun-if-changed=../src/sdk");
    println!("cargo:rerun-if-changed=../src/app/config-declarations.json");
    println!("cargo:rerun-if-changed=../scripts/build-builtin-tools.mjs");
    println!("cargo:rerun-if-changed=../scripts/tool-manifest.mjs");
    println!("cargo:rerun-if-changed=../scripts/config-declarations.mjs");
    println!("cargo:rerun-if-changed=../pnpm-lock.yaml");
    let output = std::env::var_os("OUT_DIR").expect("Cargo OUT_DIR");
    let status = std::process::Command::new("node")
        .arg("../scripts/build-builtin-tools.mjs")
        .arg(&output)
        .status()
        .expect("Node.js is required to build the built-in tools");
    assert!(
        status.success(),
        "Built-in tool generation failed; run pnpm install first"
    );
    let output = std::path::Path::new(&output);
    let capabilities = output.join("app-capabilities");
    // This directory is owned by this build script. Remove stale copies of
    // permissions deleted since the last build before taking the new snapshot.
    if capabilities.exists() {
        std::fs::remove_dir_all(&capabilities).expect("remove stale capability snapshot");
    }
    std::fs::create_dir(&capabilities).expect("create capability snapshot");
    for entry in std::fs::read_dir("capabilities").expect("read application capabilities") {
        let entry = entry.expect("read capability entry");
        if entry.file_type().expect("read capability type").is_file() {
            std::fs::copy(entry.path(), capabilities.join(entry.file_name()))
                .expect("copy application capability");
        }
    }
    std::fs::copy(
        output.join("tool_capabilities.json"),
        capabilities.join("generated-tool-capabilities.json"),
    )
    .expect("copy generated tool capabilities");
    let pattern = format!("{}/*", capabilities.to_string_lossy().replace('\\', "/"));
    tauri_build::try_build(
        tauri_build::Attributes::new().capabilities_path_pattern(pattern.leak()),
    )
    .expect("build application with declared capabilities");
}
