//! Wait for the native launcher to actually disappear before allowing recreation.
use std::sync::mpsc::{self, Receiver};
use std::time::Duration;

const DESTROY_TIMEOUT: Duration = Duration::from_secs(10);

fn wait_for_destroy(
    receiver: Receiver<()>,
    destroy: impl FnOnce() -> Result<(), String>,
    timeout: Duration,
) -> Result<(), String> {
    destroy()?;
    receiver
        .recv_timeout(timeout)
        .map_err(|error| format!("等待主界面销毁确认失败：{error}；请稍后重试。"))
}

pub fn destroy(window: &tauri::WebviewWindow) -> Result<(), String> {
    let (sender, receiver) = mpsc::sync_channel(1);
    window.on_window_event(move |event| {
        if matches!(event, tauri::WindowEvent::Destroyed) {
            let _ = sender.try_send(());
        }
    });
    wait_for_destroy(
        receiver,
        || window.destroy().map_err(|e| e.to_string()),
        DESTROY_TIMEOUT,
    )
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::sync::{Arc, Barrier, Mutex};

    #[test]
    fn destruction_holds_the_identity_lock_until_native_confirmation() {
        let identity = Arc::new(Mutex::new(()));
        let acquired = Arc::new(Barrier::new(2));
        let (destroyed, receiver) = mpsc::sync_channel(1);
        let worker = {
            let identity = identity.clone();
            let acquired = acquired.clone();
            std::thread::spawn(move || {
                let _guard = identity.lock().unwrap();
                wait_for_destroy(
                    receiver,
                    || {
                        acquired.wait();
                        Ok(())
                    },
                    Duration::from_secs(2),
                )
                .unwrap();
            })
        };
        acquired.wait();
        assert!(
            identity.try_lock().is_err(),
            "a new launcher must wait for native destruction"
        );
        destroyed.send(()).unwrap();
        worker.join().unwrap();
        assert!(identity.try_lock().is_ok());
    }

    #[test]
    fn destruction_failures_and_missing_confirmation_are_reported() {
        let (_sender, receiver) = mpsc::sync_channel(1);
        assert!(
            wait_for_destroy(receiver, || Err("destroy failed".into()), Duration::ZERO)
                .unwrap_err()
                .contains("destroy failed")
        );
        let (_sender, receiver) = mpsc::sync_channel(1);
        assert!(
            wait_for_destroy(receiver, || Ok(()), Duration::from_millis(1))
                .unwrap_err()
                .contains("等待主界面销毁确认失败")
        );
    }
}
