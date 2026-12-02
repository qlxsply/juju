use base64::{Engine, engine::general_purpose::STANDARD};
use minisign_verify::{PublicKey, Signature};
use std::{env, fs};

fn verify(data: &[u8], public_text: &str, signature_text: &str, version: &str) -> Result<(), Box<dyn std::error::Error>> {
    let public = PublicKey::decode(public_text)?;
    let signature = Signature::decode(signature_text)?;
    public.verify(data, &signature, true)?;
    let expected = format!("version:{version}");
    if !signature.trusted_comment().split('\t').any(|field| field == expected) {
        return Err("signed version does not match release tag".into());
    }
    Ok(())
}

fn main() -> Result<(), Box<dyn std::error::Error>> {
    let args: Vec<_> = env::args().collect();
    if args.len() != 4 {
        return Err("usage: verify_release <installer> <signature> <version>".into());
    }
    let encoded_key = include_str!("../../juju.key.pub");
    let public_text = String::from_utf8(STANDARD.decode(encoded_key.trim())?)?;
    let signature_text = String::from_utf8(STANDARD.decode(fs::read_to_string(&args[2])?.trim())?)?;
    verify(&fs::read(&args[1])?, &public_text, &signature_text, &args[3])?;
    println!("Update signature and version verified.");
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::verify;

    const PUBLIC: &str = "untrusted comment: minisign public key E7620F1842B4E81F\nRWQf6LRCGA9i53mlYecO4IzT51TGPpvWucNSCh1CBM0QTaLn73Y7GFO3";
    const SIGNATURE: &str = "untrusted comment: signature from minisign secret key\nRWQf6LRCGA9i59SLOFxz6NxvASXDJeRtuZykwQepbDEGt87ig1BNpWaVWuNrm73YiIiJbq71Wi+dP9eKL8OC351vwIasSSbXxwA=\ntrusted comment: timestamp:1555779966\tfile:test\nQtKMXWyYcwdpZAlPF7tE2ENJkRd1ujvKjlj1m9RtHTBnZPa5WKU5uWRs5GoP5M/VqE81QFuMKI5k/SfNQUaOAA==";

    #[test]
    fn rejects_tampering_and_signatures_without_version() {
        let missing_version = verify(b"test", PUBLIC, SIGNATURE, "1.0.0").unwrap_err().to_string();
        assert!(missing_version.contains("signed version"));
        let altered = verify(b"Test", PUBLIC, SIGNATURE, "1.0.0").unwrap_err().to_string();
        assert!(!altered.contains("signed version"));
    }
}
