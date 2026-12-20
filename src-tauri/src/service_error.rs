use serde::{Deserialize, Serialize};
use std::fmt;

#[derive(Clone, Copy, Debug, Deserialize, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) enum ErrorCode {
    InvalidInput,
    Conflict,
    Busy,
    Stopped,
    Timeout,
    OutcomeUnknown,
    OperationFailed,
}

#[derive(Clone, Debug, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ServiceError {
    pub(crate) code: ErrorCode,
    message: String,
    retryable: bool,
}

impl ServiceError {
    pub(crate) fn new(code: ErrorCode, message: impl Into<String>) -> Self {
        let retryable = matches!(code, ErrorCode::Busy | ErrorCode::Timeout);
        Self {
            code,
            message: message.into(),
            retryable,
        }
    }
}

impl fmt::Display for ServiceError {
    fn fmt(&self, output: &mut fmt::Formatter<'_>) -> fmt::Result {
        output.write_str(&self.message)
    }
}

impl From<String> for ServiceError {
    fn from(message: String) -> Self {
        Self::new(ErrorCode::OperationFailed, message)
    }
}

impl From<&str> for ServiceError {
    fn from(message: &str) -> Self {
        message.to_owned().into()
    }
}
