//! Small helpers: randomness, poisoned locks, counted threads.

use std::collections::hash_map::RandomState;
use std::hash::{BuildHasher, Hasher};
use std::io;
use std::sync::atomic::{AtomicU64, AtomicUsize, Ordering};
use std::sync::{Arc, Mutex, MutexGuard};
use std::thread::JoinHandle;
use std::time::{Duration, Instant, SystemTime, UNIX_EPOCH};

/// 64 random bits from the OS. Never fails: without the OS generator it falls back to std's
/// randomly keyed SipHash.
pub(crate) fn random_u64() -> u64 {
    getrandom::u64().unwrap_or_else(|_| {
        static COUNTER: AtomicU64 = AtomicU64::new(0);
        let mut hasher = RandomState::new().build_hasher();
        hasher.write_u64(COUNTER.fetch_add(1, Ordering::Relaxed));
        if let Ok(now) = SystemTime::now().duration_since(UNIX_EPOCH) {
            hasher.write_u128(now.as_nanos());
        }
        hasher.finish()
    })
}

/// `words` random 64-bit words as hex.
pub(crate) fn random_hex(words: usize) -> String {
    (0..words).map(|_| format!("{:016x}", random_u64())).collect()
}

/// The largest session id: the engine reads `NES_NET_SESSION_ID` with `strtol` into a signed int.
pub(crate) const MAX_SESSION_ID: u32 = i32::MAX as u32;

/// A NESRecomp netplay session id: fresh per match, in 2..=[`MAX_SESSION_ID`], and written in
/// plain decimal (never with a leading 0, which `strtol` would read as octal).
pub(crate) fn session_id() -> u32 {
    let id = (random_u64() >> 33) as u32;
    if id < 2 {
        id + 2
    } else {
        id
    }
}

/// Locks, even a mutex a panicking thread left poisoned.
pub(crate) fn lock<T>(mutex: &Mutex<T>) -> MutexGuard<'_, T> {
    mutex.lock().unwrap_or_else(|poisoned| poisoned.into_inner())
}

/// Counts something (a running thread) for as long as it lives.
pub(crate) struct LiveGuard(Arc<AtomicUsize>);

impl LiveGuard {
    pub fn new(counter: &Arc<AtomicUsize>) -> LiveGuard {
        counter.fetch_add(1, Ordering::SeqCst);
        LiveGuard(Arc::clone(counter))
    }
}

impl Drop for LiveGuard {
    fn drop(&mut self) {
        self.0.fetch_sub(1, Ordering::SeqCst);
    }
}

pub(crate) fn spawn<F: FnOnce() + Send + 'static>(name: &str, body: F) -> io::Result<JoinHandle<()>> {
    std::thread::Builder::new().name(name.to_string()).spawn(body)
}

/// Waits until `done` or `limit` elapsed; true if done.
pub(crate) fn wait_until(limit: Duration, mut done: impl FnMut() -> bool) -> bool {
    let until = Instant::now() + limit;
    loop {
        if done() {
            return true;
        }
        if Instant::now() >= until {
            return false;
        }
        std::thread::sleep(Duration::from_millis(5));
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn session_ids_fit_the_engine() {
        let ids: Vec<u32> = (0..20_000).map(|_| session_id()).collect();
        assert!(ids.iter().all(|&id| (2..=MAX_SESSION_ID).contains(&id)));
        assert!(ids.iter().any(|&id| id > 1 << 30), "the whole range is used");
        let distinct: std::collections::HashSet<u32> = ids.iter().copied().collect();
        assert!(distinct.len() > 19_900);
    }
}
