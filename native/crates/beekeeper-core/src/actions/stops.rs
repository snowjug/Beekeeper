//! What ends a request that is under way: Esc or "stop" ends everything, and a newer request ends the one before it, as
//! in the app. What an ended request has not yet done, it does not do.

use std::sync::Arc;
use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};

#[derive(Debug, Default)]
struct Counts {
    stops: AtomicU64,
    requests: AtomicU64,
}

/// The user's stops and requests, shared by the app.
#[derive(Debug, Clone, Default)]
pub struct Stops(Arc<Counts>);

impl Stops {
    /// Esc or "stop": ends everything under way.
    pub fn stop(&self) {
        self.0.stops.fetch_add(1, Ordering::SeqCst);
    }

    /// A new request, which ends the one before it.
    pub fn request(&self) -> Ticket {
        let request = self.0.requests.fetch_add(1, Ordering::SeqCst) + 1;
        Ticket {
            request: Some(request),
            ..self.confirmed()
        }
    }

    /// What only a stop ends: a yes to a question, or the Studio's "New capture".
    pub fn confirmed(&self) -> Ticket {
        Ticket {
            stops: self.clone(),
            at: self.0.stops.load(Ordering::SeqCst),
            request: None,
            cancelled: Arc::default(),
        }
    }
}

#[derive(Debug, Clone)]
pub struct Ticket {
    stops: Stops,
    at: u64,
    request: Option<u64>,
    /// The user cancelled this one (the card's Cancel while its yes runs).
    cancelled: Arc<AtomicBool>,
}

impl Ticket {
    /// Whether it was ended: nothing more is done for it.
    pub fn ended(&self) -> bool {
        let counts = &self.stops.0;
        self.cancelled.load(Ordering::SeqCst)
            || counts.stops.load(Ordering::SeqCst) != self.at
            || self
                .request
                .is_some_and(|request| counts.requests.load(Ordering::SeqCst) != request)
    }

    /// The number of the request among the requests; 0 for a yes, which is none.
    pub fn number(&self) -> u64 {
        self.request.unwrap_or_default()
    }

    /// Ends this one alone.
    pub fn cancel(&self) {
        self.cancelled.store(true, Ordering::SeqCst);
    }

    /// Ends everything, as the "stop" command does.
    pub fn stop_all(&self) {
        self.stops.stop();
    }
}
