use super::{Error, Result};
use std::time::{Duration, Instant};
use tauri::{AppHandle, Emitter};
use uuid::Uuid;
use windows_sys::Win32::{
    Foundation::{GlobalFree, HGLOBAL, HWND},
    System::{DataExchange::*, Memory::*},
};
use zeroize::{Zeroize, Zeroizing};

struct Buffer(HGLOBAL);
impl Buffer {
    fn new(data: &[u8]) -> Result<Self> {
        unsafe {
            let memory = GlobalAlloc(GMEM_MOVEABLE, data.len());
            if memory.is_null() {
                return Err(Error::Protection);
            }
            let buf = Self(memory);
            let p = GlobalLock(memory);
            if p.is_null() {
                return Err(Error::Protection);
            }
            std::ptr::copy_nonoverlapping(data.as_ptr(), p.cast(), data.len());
            GlobalUnlock(memory);
            Ok(buf)
        }
    }
    fn put(self, format: u32) -> Result<()> {
        if unsafe { SetClipboardData(format, self.0) }.is_null() {
            return Err(Error::Protection);
        }
        std::mem::forget(self);
        Ok(())
    }
}
impl Drop for Buffer {
    fn drop(&mut self) {
        unsafe {
            let p = GlobalLock(self.0);
            if !p.is_null() {
                std::slice::from_raw_parts_mut::<u8>(p.cast(), GlobalSize(self.0)).zeroize();
                GlobalUnlock(self.0);
            }
            GlobalFree(self.0);
        }
    }
}
struct Access;
impl Access {
    fn open(hwnd: HWND) -> Result<Self> {
        for delay in [0, 10, 20, 40, 80] {
            if delay > 0 {
                std::thread::sleep(Duration::from_millis(delay))
            }
            if unsafe { OpenClipboard(hwnd) } != 0 {
                return Ok(Self);
            }
        }
        Err(Error::Busy)
    }
}
impl Drop for Access {
    fn drop(&mut self) {
        unsafe {
            CloseClipboard();
        }
    }
}
fn format(name: &str) -> Result<u32> {
    let name: Vec<_> = name.encode_utf16().chain([0]).collect();
    let format = unsafe { RegisterClipboardFormatW(name.as_ptr()) };
    if format == 0 {
        return Err(Error::Protection);
    }
    Ok(format)
}
pub struct Lease {
    operation: Uuid,
    marker: [u8; 32],
    format: u32,
    sequence: u32,
    deadline: Instant,
    pub owner: String,
    warned: bool,
}
impl Lease {
    fn clear(&self) -> Result<&'static str> {
        let _access = Access::open(std::ptr::null_mut())?;
        unsafe {
            if GetClipboardSequenceNumber() != self.sequence {
                return Ok("replaced");
            }
            let memory = GetClipboardData(self.format);
            if memory.is_null() || GlobalSize(memory) < self.marker.len() {
                return Err(Error::Protection);
            }
            let p = GlobalLock(memory);
            if p.is_null() {
                return Err(Error::Protection);
            }
            let matches =
                std::slice::from_raw_parts::<u8>(p.cast(), self.marker.len()) == self.marker;
            GlobalUnlock(memory);
            if !matches {
                return Ok("replaced");
            }
            if EmptyClipboard() == 0 {
                return Err(Error::Protection);
            }
        }
        Ok("cleared")
    }
}
#[derive(Default)]
pub struct Clipboard(Option<Lease>);
impl Clipboard {
    pub fn active(&self) -> bool {
        self.0.is_some()
    }
    pub fn write(
        &mut self,
        hwnd: HWND,
        owner: &str,
        text: &str,
        ttl: u64,
        valid: impl Fn() -> bool,
    ) -> Result<serde_json::Value> {
        if text.is_empty()
            || text.contains('\0')
            || !matches!(ttl, 5 | 10 | 15 | 20)
            || text.len() > super::LIMIT as usize
        {
            return Err(Error::Input);
        }
        let mut buf = Zeroizing::new(Vec::new());
        buf.try_reserve_exact((text.len() + 1) * 2)
            .map_err(|_| Error::Protection)?;
        buf.extend(text.encode_utf16().chain([0]).flat_map(u16::to_le_bytes));
        let operation = Uuid::new_v4();
        let marker = super::crypto::random()?;
        let tag = format("JuJu.Sensitive.Owner.v1")?;
        let entries = [
            (
                format("CanIncludeInClipboardHistory")?,
                Buffer::new(&[0; 4])?,
            ),
            (format("CanUploadToCloudClipboard")?, Buffer::new(&[0; 4])?),
            (
                format("ExcludeClipboardContentFromMonitorProcessing")?,
                Buffer::new(&[1, 0, 0, 0])?,
            ),
            (tag, Buffer::new(&marker)?),
            (13, Buffer::new(&buf)?),
        ];
        let _access = Access::open(hwnd)?;
        if !valid() {
            return Err(Error::Stopped);
        }
        if unsafe { EmptyClipboard() } == 0 {
            return Err(Error::Protection);
        }
        for (format, entry) in entries {
            entry.put(format)?
        }
        let sequence = unsafe { GetClipboardSequenceNumber() };
        self.0 = Some(Lease {
            operation,
            owner: owner.to_owned(),
            marker,
            format: tag,
            sequence,
            deadline: Instant::now() + Duration::from_secs(ttl),
            warned: false,
        });
        Ok(serde_json::json!({"operation":operation,"ttlSeconds":ttl,"remainingMs":ttl*1000}))
    }
    pub fn tick(&mut self, app: &AppHandle, force: bool, id: Option<Uuid>) -> &'static str {
        let Some(lease) = self.0.as_mut() else {
            return "replaced";
        };
        if id.is_some_and(|id| id != lease.operation) {
            return "replaced";
        }
        let status = if unsafe { GetClipboardSequenceNumber() } != lease.sequence {
            "replaced"
        } else if !force && Instant::now() < lease.deadline {
            return "active";
        } else {
            lease.clear().unwrap_or("cleanupFailed")
        };
        if !lease.warned || status != "cleanupFailed" {
            let _ = app.emit_to(
                lease.owner.as_str(),
                "sensitive-clipboard:changed",
                serde_json::json!({"operation":lease.operation,"state":status}),
            );
        }
        if status == "cleanupFailed" {
            if !lease.warned {
                use tauri_plugin_notification::NotificationExt;
                log::warn!("protected clipboard cleanup failed");
                let _ = app
                    .notification()
                    .builder()
                    .title("JuJu")
                    .body("剪贴板可能仍含敏感内容，请手动清除")
                    .show();
            }
            lease.warned = true;
            lease.deadline = Instant::now() + Duration::from_secs(1);
        } else {
            self.0 = None
        }
        status
    }
}
