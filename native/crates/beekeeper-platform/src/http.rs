//! JSON over https, with the system's TLS and certificate store.

use std::time::Duration;

use beekeeper_core::actions::FetchError;
use serde_json::Value;
use ureq::Error;
use ureq::tls::{RootCerts, TlsConfig, TlsProvider};

pub(crate) fn get_json(url: &str, timeout: Duration) -> Result<Value, FetchError> {
    let tls = TlsConfig::builder()
        .provider(TlsProvider::NativeTls)
        .root_certs(RootCerts::PlatformVerifier)
        .build();
    let agent: ureq::Agent = ureq::Agent::config_builder()
        .tls_config(tls)
        .https_only(true)
        .timeout_global(Some(timeout))
        .build()
        .into();
    let failed = |error: Error| match error {
        Error::StatusCode(status) => FetchError::Status(status),
        Error::Timeout(_) => FetchError::Timeout,
        Error::Json(_) => FetchError::Json,
        _ => FetchError::Network,
    };
    agent
        .get(url)
        .header("accept", "application/json")
        .call()
        .map_err(failed)?
        .body_mut()
        .read_json()
        .map_err(failed)
}
