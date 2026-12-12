fn main() {
    println!("cargo:rerun-if-changed=../src/tools");
    println!("cargo:rerun-if-changed=../src/sdk");
    println!("cargo:rerun-if-changed=../src/app/config-declarations.json");
    println!("cargo:rerun-if-changed=../scripts/build-builtin-tools.mjs");
    println!("cargo:rerun-if-changed=../scripts/config-declarations.mjs");
    println!("cargo:rerun-if-changed=../pnpm-lock.yaml");
    let output = std::env::var_os("OUT_DIR").expect("Cargo OUT_DIR");
    let status = std::process::Command::new("node")
        .arg("../scripts/build-builtin-tools.mjs")
        .arg(output)
        .status()
        .expect("Node.js is required to build the built-in tools");
    assert!(
        status.success(),
        "Built-in tool generation failed; run pnpm install first"
    );
    tauri_build::build()
}
