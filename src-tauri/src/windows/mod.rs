#[cfg(windows)]
pub(crate) mod developer_mode;
pub(crate) mod launcher_destroy;
pub(crate) mod launcher_position;
pub(crate) mod management;
pub(crate) mod resources;
pub(crate) mod tool_close;
pub(crate) mod tool_windows;
#[cfg(test)]
mod window_lifecycle;
pub(crate) mod window_operations;
pub(crate) mod window_ready;
pub(crate) mod window_sizes;
