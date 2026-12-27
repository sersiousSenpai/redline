// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Yusuf Al-Bazian
//! Sound in a browser page: stop it for good, pause it, mute it, and say
//! whether it plays.
//!
//! WebKit's own calls do the work, because a script only reaches the page's
//! own `<video>` and `<audio>`: an embedded player lives in a frame of its
//! own and kept playing (measured with an offscreen WKWebView, as were the
//! rest here), and so does sound a page synthesizes. The public ones are
//! macOS 11.3 / 12.0; the minimum is 11.0, and there the script is what is
//! left. `_isPlayingAudio` and `_setPageMuted:` are private: a macOS that
//! drops either hides the speaker, and nothing else changes.
//!
//! WebKit throws from most of these on a page whose process is suspended. An
//! Objective-C exception that unwinds into Rust aborts the app, so every
//! call is made inside `guarded`.

use std::collections::{BTreeMap, HashSet};
use std::sync::{Mutex, OnceLock};

use serde::Serialize;
use tauri::{AppHandle, Manager, Runtime, Webview};

/// What a page's tab shows: a speaker while it plays, muted or not.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
pub struct Sound {
    playing: bool,
    muted: bool,
}

/// The pages the reader muted. A suspended page's view is gone and its mute
/// with it: the next one made for the tab is muted again.
static MUTED: OnceLock<Mutex<HashSet<String>>> = OnceLock::new();
fn muted(label: &str) -> bool {
    MUTED.get_or_init(Default::default).lock().unwrap().contains(label)
}
fn note_muted(label: &str, on: bool) {
    let mut set = MUTED.get_or_init(Default::default).lock().unwrap();
    if on { set.insert(label.to_owned()); } else { set.remove(label); }
}

fn page_label(label: &str) -> bool { label.starts_with("browser-") }

/// Every media element of the page's own document, where WebKit has no call
/// for it. Before a close the source goes too, which ends the decoder and its
/// session.
const PAUSE_JS: &str = "(function(){try{document.querySelectorAll('video,audio').forEach(function(m){try{m.pause();}catch(e){}});}catch(e){}})()";
const STOP_JS: &str = "(function(){try{document.querySelectorAll('video,audio').forEach(function(m){try{m.pause();m.muted=true;m.removeAttribute('src');m.srcObject=null;m.load();}catch(e){}});}catch(e){}})()";

#[cfg(target_os = "macos")]
mod native {
    use std::panic::AssertUnwindSafe;

    use block2::Block;
    use objc2::runtime::{AnyObject, Sel};
    use objc2::{msg_send, sel};

    /// `f`'s answer, or `None` when it threw.
    pub fn guarded<R>(f: impl FnOnce() -> R) -> Option<R> {
        objc2::exception::catch(AssertUnwindSafe(f))
            .map_err(|e| tracing::warn!(error = ?e, "WebKit refused a media call"))
            .ok()
    }
    fn has(view: &AnyObject, sel: Sel) -> bool {
        // SAFETY: every NSObject answers `respondsToSelector:`.
        unsafe { msg_send![view, respondsToSelector: sel] }
    }
    /// The completion handlers are all nullable, and nothing waits on them.
    const NIL: *mut Block<dyn Fn()> = std::ptr::null_mut();

    /// Pause everything, frames included. False where WebKit has no call.
    pub fn pause(view: &AnyObject) -> bool {
        // SAFETY (here and below): on the main thread with a live view, and
        // each message is one it says it responds to, with the argument types
        // of its declaration in WKWebView.h / WKWebViewPrivate.h.
        guarded(|| unsafe {
            if has(view, sel!(pauseAllMediaPlaybackWithCompletionHandler:)) {
                let _: () = msg_send![view, pauseAllMediaPlaybackWithCompletionHandler: NIL];
            } else if has(view, sel!(pauseAllMediaPlayback:)) {
                let _: () = msg_send![view, pauseAllMediaPlayback: NIL];
            } else {
                return false;
            }
            true
        })
        .unwrap_or(false)
    }

    /// Stop everything for good: this page is closing. Full screen and
    /// picture-in-picture close, playback is held (a page's own script can't
    /// start it again), and the page is muted for what a hold doesn't cover,
    /// an AudioContext resumed. False where WebKit has no call.
    pub fn stop(view: &AnyObject) -> bool {
        let _ = guarded(|| unsafe {
            if has(view, sel!(closeAllMediaPresentationsWithCompletionHandler:)) {
                let _: () = msg_send![view, closeAllMediaPresentationsWithCompletionHandler: NIL];
            } else if has(view, sel!(closeAllMediaPresentations)) {
                let _: () = msg_send![view, closeAllMediaPresentations];
            }
        });
        let _ = set_muted(view, true);
        guarded(|| unsafe {
            if has(view, sel!(setAllMediaPlaybackSuspended:completionHandler:)) {
                let _: () = msg_send![view, setAllMediaPlaybackSuspended: true, completionHandler: NIL];
            } else if has(view, sel!(suspendAllMediaPlayback:)) {
                let _: () = msg_send![view, suspendAllMediaPlayback: NIL];
            } else {
                return false;
            }
            true
        })
        .unwrap_or(false)
    }

    /// Whether the page makes sound now, muted or not. `None` where WebKit
    /// doesn't say.
    pub fn playing(view: &AnyObject) -> Option<bool> {
        guarded(|| unsafe { has(view, sel!(_isPlayingAudio)).then(|| msg_send![view, _isPlayingAudio]) }).flatten()
    }

    pub fn can_mute(view: &AnyObject) -> bool {
        guarded(|| has(view, sel!(_setPageMuted:))).unwrap_or(false)
    }
    /// `_WKMediaMutedState` is a set of flags; the first is the sound.
    pub fn set_muted(view: &AnyObject, on: bool) -> bool {
        can_mute(view) && guarded(|| unsafe { let _: () = msg_send![view, _setPageMuted: usize::from(on)]; }).is_some()
    }

    /// Run `f` on the page's WKWebView, on the main thread, after what was
    /// already asked of it.
    pub fn with<R: tauri::Runtime>(view: &tauri::Webview<R>, f: impl FnOnce(&AnyObject) + Send + 'static) -> tauri::Result<()> {
        view.with_webview(move |page| {
            // SAFETY: `inner()` is the live WKWebView, borrowed for this call.
            if let Some(page) = unsafe { (page.inner() as *const AnyObject).as_ref() } { f(page); }
        })
    }
}

/// Silence a page that is about to be destroyed. Closing a view alone doesn't
/// always end its media session, so sound went on with no page to stop it on.
pub fn stop<R: Runtime>(view: &Webview<R>) {
    halt(view, STOP_JS, true);
}
fn halt<R: Runtime>(view: &Webview<R>, script: &'static str, for_good: bool) {
    #[cfg(target_os = "macos")]
    {
        let page = view.clone();
        let _ = native::with(view, move |native| {
            let done = if for_good { native::stop(native) } else { native::pause(native) };
            if !done { let _ = page.eval(script); }
        });
    }
    #[cfg(not(target_os = "macos"))]
    {
        let _ = for_good;
        let _ = view.eval(script);
    }
}

/// The page is closed, not suspended: a mute was this page's.
pub fn forget(label: &str) { note_muted(label, false); }

/// A view just made for a tab the reader had muted.
pub fn restore_mute<R: Runtime>(view: &Webview<R>) {
    #[cfg(target_os = "macos")]
    if muted(view.label()) {
        let _ = native::with(view, |native| { native::set_muted(native, true); });
    }
    #[cfg(not(target_os = "macos"))]
    let _ = view;
}

/// Asks each page at once, and waits for the main thread once.
#[cfg(target_os = "macos")]
async fn ask<R: Runtime, T: Send + 'static>(views: Vec<(String, Webview<R>)>, f: fn(&objc2::runtime::AnyObject) -> Option<T>) -> Vec<(String, T)> {
    let (send, mut receive) = tokio::sync::mpsc::unbounded_channel();
    for (label, view) in views {
        let send = send.clone();
        let _ = native::with(&view, move |native| { let _ = send.send((label, f(native))); });
    }
    drop(send);
    let mut answers = Vec::new();
    let _ = tokio::time::timeout(std::time::Duration::from_secs(1), async {
        while let Some((label, answer)) = receive.recv().await {
            if let Some(answer) = answer { answers.push((label, answer)); }
        }
    }).await;
    answers
}

/// Whether a page is making sound: such a page is never suspended.
pub async fn is_playing<R: Runtime>(view: Webview<R>) -> bool {
    #[cfg(target_os = "macos")]
    { ask(vec![(String::new(), view)], native::playing).await.first().is_some_and(|(_, playing)| *playing) }
    #[cfg(not(target_os = "macos"))]
    { let _ = view; false }
}

/// The pages whose tabs show a speaker, by label: playing, or muted by the
/// reader. Empty where WebKit can't both say and mute, so no tab shows one.
#[tauri::command]
pub async fn browser_sound(app: AppHandle) -> BTreeMap<String, Sound> {
    #[cfg(target_os = "macos")]
    {
        let pages = app.webviews().into_iter().filter(|(label, _)| page_label(label)).collect();
        ask(pages, |view| native::playing(view).filter(|_| native::can_mute(view))).await.into_iter()
            .map(|(label, playing)| { let muted = muted(&label); (label, Sound { playing, muted }) })
            .filter(|(_, sound)| sound.playing || sound.muted)
            .collect()
    }
    #[cfg(not(target_os = "macos"))]
    { let _ = app; BTreeMap::new() }
}

#[tauri::command]
pub async fn browser_set_muted(app: AppHandle, label: String, muted: bool) -> Result<(), String> {
    if !page_label(&label) { return Err("A browser page target is required".into()); }
    let view = app.get_webview(&label).ok_or("This page is no longer open")?;
    #[cfg(target_os = "macos")]
    {
        let set: fn(&objc2::runtime::AnyObject) -> Option<()> = if muted { |view| native::set_muted(view, true).then_some(()) } else { |view| native::set_muted(view, false).then_some(()) };
        if ask(vec![(label.clone(), view)], set).await.is_empty() { return Err("This page's sound can't be muted".into()); }
        note_muted(&label, muted);
        Ok(())
    }
    #[cfg(not(target_os = "macos"))]
    { let _ = (view, muted); Err("This page's sound can't be muted".into()) }
}

/// Pause what a page plays, and leave it open.
#[tauri::command]
pub fn browser_pause(app: AppHandle, label: String) {
    if !page_label(&label) { return; }
    if let Some(view) = app.get_webview(&label) { halt(&view, PAUSE_JS, false); }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_mute_is_the_pages_until_it_closes() {
        assert!(!muted("browser-mute-a"));
        note_muted("browser-mute-a", true);
        assert!(muted("browser-mute-a") && !muted("browser-mute-b"));
        forget("browser-mute-a");
        assert!(!muted("browser-mute-a"));
    }

    /// Both ways a page's view goes away stop its sound first, and through
    /// here: the script they once ran misses embedded players.
    #[test]
    fn closing_and_suspending_both_stop_the_sound_first() {
        let lib = include_str!("lib.rs");
        for name in ["fn browser_close(", "async fn browser_suspend("] {
            let body = lib.split(name).nth(1).unwrap().split("\n}\n").next().unwrap();
            let stop = body.find("browser_media::stop(&wv)").unwrap_or_else(|| panic!("{name} leaves the sound on"));
            assert!(stop < body.find("wv.close()").unwrap(), "{name} stops the sound after the view is gone");
        }
        assert!(!lib.contains("querySelectorAll('video,audio').forEach"), "a media script of its own is back in lib.rs");
    }

    #[cfg(target_os = "macos")]
    mod webkit {
        use super::super::native::*;
        use objc2::rc::Retained;
        use objc2::runtime::{AnyObject, NSObject};
        use objc2::{define_class, msg_send, AllocAnyThread, DefinedClass};
        use objc2_foundation::NSArray;
        use std::cell::RefCell;

        #[test]
        fn a_webkit_without_the_calls_says_nothing_and_falls_back() {
            let plain = NSObject::new();
            assert_eq!(playing(&plain), None);
            assert!(!can_mute(&plain) && !set_muted(&plain, true));
            assert!(!pause(&plain) && !stop(&plain), "the caller runs the script");
        }

        #[test]
        fn an_exception_is_an_answer_not_an_abort() {
            let empty = NSArray::<NSObject>::new();
            assert!(guarded(|| empty.objectAtIndex(3)).is_none());
        }

        #[derive(Default)]
        struct Log { calls: RefCell<Vec<String>>, throws: bool }
        impl Log {
            fn note(&self, call: &str) {
                self.calls.borrow_mut().push(call.into());
                if self.throws { NSArray::<NSObject>::new().objectAtIndex(3); }
            }
        }
        define_class!(
            /// A view of macOS 12 on, which logs what it is asked.
            #[unsafe(super(NSObject))]
            #[ivars = Log]
            struct Page;
            impl Page {
                #[unsafe(method(closeAllMediaPresentationsWithCompletionHandler:))]
                fn close_presentations(&self, done: *mut AnyObject) { assert!(done.is_null()); self.ivars().note("close presentations"); }
                #[unsafe(method(pauseAllMediaPlaybackWithCompletionHandler:))]
                fn pause_all(&self, _done: *mut AnyObject) { self.ivars().note("pause"); }
                #[unsafe(method(setAllMediaPlaybackSuspended:completionHandler:))]
                fn hold(&self, on: bool, _done: *mut AnyObject) { self.ivars().note(if on { "hold" } else { "release" }); }
                #[unsafe(method(_isPlayingAudio))]
                fn is_playing(&self) -> bool { self.ivars().note("playing?"); true }
                #[unsafe(method(_setPageMuted:))]
                fn mute(&self, state: usize) { self.ivars().note(&format!("mute {state}")); }
            }
        );
        fn page(throws: bool) -> Retained<Page> {
            let page = Page::alloc().set_ivars(Log { throws, ..Log::default() });
            // SAFETY: NSObject's designated initializer.
            unsafe { msg_send![super(page), init] }
        }

        #[test]
        fn a_closing_page_is_closed_muted_and_held() {
            let view = page(false);
            assert!(stop(&view));
            assert_eq!(*view.ivars().calls.borrow(), ["close presentations", "mute 1", "hold"]);
            assert!(pause(&view));
            assert_eq!(playing(&view), Some(true));
            assert!(set_muted(&view, false));
            assert_eq!(view.ivars().calls.borrow()[3..], ["pause", "playing?", "mute 0"]);
        }

        #[test]
        fn a_page_that_throws_at_every_call_is_still_asked_each_and_falls_back() {
            let view = page(true);
            assert!(!stop(&view));
            assert_eq!(*view.ivars().calls.borrow(), ["close presentations", "mute 1", "hold"]);
            assert!(!pause(&view) && !set_muted(&view, true));
            assert_eq!(playing(&view), None);
        }
    }
}
