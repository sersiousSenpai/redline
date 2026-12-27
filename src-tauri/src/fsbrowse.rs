// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Yusuf Al-Bazian
//! Read-only filesystem browsing for the project-folder explorer. The frontend
//! surfaces a terminal's live working directory (see `pty::pty_cwd`) as a
//! sidebar tab and lazily walks it one level at a time via `list_dir`, opening
//! individual files read-only through `read_text_file`.
//!
//! These commands read arbitrary paths the user points the explorer at. That is
//! acceptable: the app already spawns the user's login shell with full
//! privileges, so file browsing grants nothing the terminal didn't already.

use std::fs;
use std::path::Path;

use base64::Engine;
use serde::Serialize;

/// One entry in a directory listing. `path` is absolute so the frontend can
/// recurse without reconstructing it.
#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct DirEntry {
    pub name: String,
    pub path: String,
    pub is_dir: bool,
}

/// A file's contents, or a flag explaining why they were withheld. Exactly one
/// of `content` / `is_binary` / `too_large` is meaningful: text files return
/// `content`; binaries and oversized files return their flag with no content.
#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct FileContent {
    pub content: Option<String>,
    pub is_binary: bool,
    pub too_large: bool,
    pub size: u64,
}

/// Files larger than this are not loaded into the viewer — the UI shows a
/// "too large" notice instead of locking up rendering a multi-megabyte string.
const MAX_FILE_BYTES: u64 = 2 * 1024 * 1024;

/// List one directory level. Directories sort first, then case-insensitive by
/// name — the conventional file-explorer order. Entries whose metadata can't be
/// read (broken symlinks, races) are skipped rather than failing the whole list.
/// On the blocking pool (`OFF_MAIN_COMMANDS`), so a slow directory read stays
/// off the UI thread.
#[tauri::command]
pub fn list_dir(path: String) -> Result<Vec<DirEntry>, String> {
    let read = fs::read_dir(&path).map_err(|e| format!("{path}: {e}"))?;
    let mut entries: Vec<DirEntry> = read
        .filter_map(|entry| {
            let entry = entry.ok()?;
            let is_dir = entry.file_type().ok()?.is_dir();
            let name = entry.file_name().to_string_lossy().into_owned();
            let path = entry.path().to_string_lossy().into_owned();
            Some(DirEntry { name, path, is_dir })
        })
        .collect();
    sort_entries(&mut entries);
    Ok(entries)
}

/// Directories first, then case-insensitive name — pulled out so it can be
/// unit-tested without touching the filesystem.
fn sort_entries(entries: &mut [DirEntry]) {
    entries.sort_by(|a, b| {
        b.is_dir
            .cmp(&a.is_dir)
            .then_with(|| a.name.to_lowercase().cmp(&b.name.to_lowercase()))
    });
}

/// Read a file for the read-only viewer. Oversized files and binaries are
/// reported via flags instead of content so the UI can explain the omission.
/// On the blocking pool (`OFF_MAIN_COMMANDS`) so reading + UTF-8 validating a
/// couple of megabytes never blocks the UI thread.
#[tauri::command]
pub fn read_text_file(path: String) -> Result<FileContent, String> {
    let meta = fs::metadata(&path).map_err(|e| format!("{path}: {e}"))?;
    let size = meta.len();
    if size > MAX_FILE_BYTES {
        return Ok(FileContent {
            content: None,
            is_binary: false,
            too_large: true,
            size,
        });
    }
    let bytes = fs::read(&path).map_err(|e| format!("{path}: {e}"))?;
    // A NUL byte is the cheap, reliable "this isn't text" signal that editors
    // use; UTF-8 text never contains one.
    if bytes.contains(&0) {
        return Ok(FileContent {
            content: None,
            is_binary: true,
            too_large: false,
            size,
        });
    }
    match String::from_utf8(bytes) {
        Ok(content) => Ok(FileContent {
            content: Some(content),
            is_binary: false,
            too_large: false,
            size,
        }),
        // Non-UTF-8 (e.g. Latin-1, or truly binary without a NUL): treat as
        // binary rather than lossily mangling it in the viewer.
        Err(_) => Ok(FileContent {
            content: None,
            is_binary: true,
            too_large: false,
            size,
        }),
    }
}

/// Images can reasonably be larger than text files; cap higher so typical
/// screenshots and assets load, but still guard against multi-hundred-MB files.
const MAX_IMAGE_BYTES: u64 = 16 * 1024 * 1024;

/// A file's raw bytes, base64-encoded for the frontend to drop into a data URL
/// (e.g. image previews). `data` is withheld when the file exceeds the cap.
#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct BinaryFile {
    pub data: Option<String>,
    pub too_large: bool,
    pub size: u64,
}

/// Read a file as base64 — used by the viewer to show images (and any other
/// binary the UI knows how to render) inline without the asset protocol.
/// On the blocking pool (`OFF_MAIN_COMMANDS`) so reading + base64-encoding up
/// to 16 MB stays off the UI thread.
#[tauri::command]
pub fn read_file_base64(path: String) -> Result<BinaryFile, String> {
    let meta = fs::metadata(&path).map_err(|e| format!("{path}: {e}"))?;
    let size = meta.len();
    if size > MAX_IMAGE_BYTES {
        return Ok(BinaryFile {
            data: None,
            too_large: true,
            size,
        });
    }
    let bytes = fs::read(&path).map_err(|e| format!("{path}: {e}"))?;
    let data = base64::engine::general_purpose::STANDARD.encode(&bytes);
    Ok(BinaryFile {
        data: Some(data),
        too_large: false,
        size,
    })
}

/// Write UTF-8 text to a file, creating parent directories as needed. Used by
/// the in-app markdown note editor. Returns the absolute path written so the UI
/// can show it in a toast.
///
/// Like the read commands above, this trusts the path the user pointed the app
/// at — the app already runs the user's shell with full privileges, so writing
/// where they can already write grants nothing new. The blocking pool
/// (`OFF_MAIN_COMMANDS`) keeps disk I/O off the UI thread.
#[tauri::command]
pub fn save_text_file(path: String, content: String) -> Result<String, String> {
    let p = Path::new(&path);
    if let Some(parent) = p.parent() {
        fs::create_dir_all(parent).map_err(|e| format!("{}: {e}", parent.display()))?;
    }
    fs::write(p, content).map_err(|e| format!("{path}: {e}"))?;
    Ok(p.to_string_lossy().into_owned())
}

// --- Attachments ------------------------------------------------------------
// Files the user adds to feedback or to a chat ("make it look like this" + a
// screenshot). They are COPIED into app data at capture time rather than
// referenced where they landed: submit can happen minutes or hours later, and a
// source the user has since moved, renamed, or emptied from the trash would
// break the payload silently — at exactly the moment the agent tries to read it.
// A screenshot dragged from its corner thumbnail is the sharp case: macOS
// deletes that file seconds after the drop. A paste has no source path at all
// (it is bytes on the clipboard), so it must be written somewhere regardless.

/// Attachments live at `<app_data_dir>/attachments/<owner>/<name>`, mirroring
/// the existing `briefs/<session-id>/` layout. The owner is what the files are
/// deleted with: a plan session's id, or a chat's (`chat-…`, `browse-…`,
/// `mission-…`, `draft-…`, `review-…`, `agent-…`), or `home` while the front door still
/// holds them.
const ATTACHMENTS_DIR: &str = "attachments";

/// The front door's files, until what they were attached to exists.
const HOME_OWNER: &str = "home";
/// Owners nothing ever deletes, by prefix: a terminal's composer and a code
/// review. The front door is a third.
const UNOWNED: [&str; 2] = ["agent-", "review-"];
/// How long an unowned file is kept. Longer than any draft is likely to sit,
/// and the path may be in a plan's or an agent's first prompt.
const UNOWNED_MAX_AGE: std::time::Duration = std::time::Duration::from_secs(30 * 24 * 60 * 60);

/// Cap on a single attachment. Matches the image-read cap: big enough for any
/// screenshot or mock, small enough that a stray multi-hundred-MB file can't
/// quietly fill the app-data directory.
const MAX_ATTACHMENT_BYTES: u64 = 16 * 1024 * 1024;

/// A stored attachment, in exactly the shape the comment record keeps.
#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SavedAttachment {
    pub path: String,
    pub name: String,
    pub mime: String,
    pub bytes: u64,
}

/// Best-effort content type from the extension. Only used for the UI chip and
/// as a hint in the payload, so an unknown type degrades to the generic
/// `application/octet-stream` rather than failing the capture.
fn mime_for(name: &str) -> &'static str {
    let ext = name
        .rsplit_once('.')
        .map(|(_, e)| e.to_ascii_lowercase())
        .unwrap_or_default();
    match ext.as_str() {
        "png" => "image/png",
        "jpg" | "jpeg" => "image/jpeg",
        "gif" => "image/gif",
        "webp" => "image/webp",
        "svg" => "image/svg+xml",
        "heic" => "image/heic",
        "pdf" => "application/pdf",
        "txt" | "log" => "text/plain",
        "md" => "text/markdown",
        "json" => "application/json",
        "csv" => "text/csv",
        _ => "application/octet-stream",
    }
}

/// Where `owner`'s files live under `root`. The owner reaches here from the
/// frontend and becomes a path component, so an id that isn't already a plain
/// name is refused, never cleaned up into somebody else's folder.
fn owner_dir(root: &Path, owner: &str) -> Result<std::path::PathBuf, String> {
    if owner.is_empty() || crate::sanitize_basename(owner) != owner {
        return Err("invalid attachment owner".to_string());
    }
    Ok(root.join(owner))
}

pub(crate) fn attachments_root(app: &tauri::AppHandle) -> Result<std::path::PathBuf, String> {
    use tauri::Manager;
    Ok(app
        .path()
        .app_data_dir()
        .map_err(|e| format!("could not resolve the app data directory: {e}"))?
        .join(ATTACHMENTS_DIR))
}

/// Resolve (and create) an owner's attachment directory.
fn attachment_dir(app: &tauri::AppHandle, owner: &str) -> Result<std::path::PathBuf, String> {
    let dir = owner_dir(&attachments_root(app)?, owner)?;
    fs::create_dir_all(&dir).map_err(|e| format!("{}: {e}", dir.display()))?;
    Ok(dir)
}

/// The `--add-dir` that lets a chat's `claude` read the files the user gave
/// it: they live in app data, outside a project's working folder, and a
/// headless read out there is refused. Only that chat's own folder, and
/// nothing at all until it has one. (Codex's read-only sandbox reads anywhere.)
pub fn attachment_read_args(app: &tauri::AppHandle, owner: &str) -> Vec<String> {
    attachments_root(app)
        .map(|root| read_args_in(&root, owner))
        .unwrap_or_default()
}

fn read_args_in(root: &Path, owner: &str) -> Vec<String> {
    match owner_dir(root, owner) {
        Ok(dir) if dir.is_dir() => vec!["--add-dir".to_string(), dir.to_string_lossy().into_owned()],
        _ => Vec::new(),
    }
}

/// Turn a proposed filename into a safe, non-colliding one inside `dir`.
/// `sanitize_basename` is the security boundary (it strips every path
/// separator, so nothing can land outside `dir`); `dedup_path` keeps a second
/// "Screenshot.png" from clobbering the first.
fn attachment_path(dir: &std::path::Path, filename: &str) -> std::path::PathBuf {
    let name = crate::sanitize_basename(filename);
    let name = if name.is_empty() {
        "attachment".to_string()
    } else {
        name
    };
    crate::dedup_path(dir, &name)
}

fn describe(path: &std::path::Path, bytes: u64) -> SavedAttachment {
    let name = path
        .file_name()
        .map(|n| n.to_string_lossy().into_owned())
        .unwrap_or_else(|| "attachment".to_string());
    SavedAttachment {
        mime: mime_for(&name).to_string(),
        path: path.to_string_lossy().into_owned(),
        name,
        bytes,
    }
}

/// Store pasted bytes as an attachment of `session_id` (any owner). The
/// clipboard path: there is no source file to copy, only base64 from a `File`
/// the composer read.
#[tauri::command]
pub fn save_attachment(
    app: tauri::AppHandle,
    session_id: String,
    filename: String,
    base64_data: String,
) -> Result<SavedAttachment, String> {
    let bytes = base64::engine::general_purpose::STANDARD
        .decode(base64_data.as_bytes())
        .map_err(|e| format!("could not decode the pasted file: {e}"))?;
    if bytes.len() as u64 > MAX_ATTACHMENT_BYTES {
        return Err(format!(
            "that file is larger than the {} MB attachment limit",
            MAX_ATTACHMENT_BYTES / (1024 * 1024)
        ));
    }
    let dir = attachment_dir(&app, &session_id)?;
    let path = attachment_path(&dir, &filename);
    fs::write(&path, &bytes).map_err(|e| format!("{}: {e}", path.display()))?;
    Ok(describe(&path, bytes.len() as u64))
}

/// Copy a dropped file into the attachment directory of `session_id` (any
/// owner). The drag path: the OS hands us a real absolute source path (see the
/// drop router, `src/lib/nativeFileDrop.ts`).
#[tauri::command]
pub fn import_attachment(
    app: tauri::AppHandle,
    session_id: String,
    src_path: String,
) -> Result<SavedAttachment, String> {
    import_into(&attachments_root(&app)?, &session_id, &src_path)
}

fn import_into(root: &Path, owner: &str, src_path: &str) -> Result<SavedAttachment, String> {
    let src = Path::new(src_path);
    let meta = fs::metadata(src).map_err(|e| format!("{src_path}: {e}"))?;
    if meta.is_dir() {
        return Err("folders can't be attached — pick a file".to_string());
    }
    let size = meta.len();
    if size > MAX_ATTACHMENT_BYTES {
        return Err(format!(
            "that file is larger than the {} MB attachment limit",
            MAX_ATTACHMENT_BYTES / (1024 * 1024)
        ));
    }
    let dir = owner_dir(root, owner)?;
    // Already this owner's own copy: one file, not two.
    if src.parent() == Some(dir.as_path()) {
        return Ok(describe(src, size));
    }
    fs::create_dir_all(&dir).map_err(|e| format!("{}: {e}", dir.display()))?;
    // The source basename is untrusted: it can carry separators or `..` on a
    // hostile/odd filesystem, so it goes through the same sanitizer as a pasted
    // name rather than being joined as-is.
    let path = attachment_path(&dir, src_path);
    // What the front door was holding moves to the chat it started, so the
    // chat's delete takes the only copy.
    let from_home = src.parent() == Some(root.join(HOME_OWNER).as_path());
    if !(from_home && fs::rename(src, &path).is_ok()) {
        fs::copy(src, &path).map_err(|e| format!("{}: {e}", path.display()))?;
        // The copy keeps the original's date, and the sweep reads it as how
        // long the file has been here: an old picture would go at the next
        // launch.
        let _ = fs::File::open(&path).and_then(|file| file.set_modified(std::time::SystemTime::now()));
    }
    Ok(describe(&path, size))
}

/// `text` with every attachment it names copied to `owner`, and its new path
/// in place of the old one. A message that becomes a draft or a page chat
/// takes its files along, so they outlive the chat they came from and its
/// agent can read them.
#[tauri::command]
pub fn adopt_attachments(app: tauri::AppHandle, owner: String, text: String) -> Result<String, String> {
    Ok(adopt_in(&attachments_root(&app)?, &owner, &text))
}

pub(crate) fn adopt_in(root: &Path, owner: &str, text: &str) -> String {
    let prefix = format!("{}/", root.display());
    let mut moved = std::collections::HashMap::<String, String>::new();
    let mut out = String::with_capacity(text.len());
    let mut rest = text;
    while let Some(at) = rest.find(&prefix) {
        out.push_str(&rest[..at]);
        let path_on = &rest[at..];
        // A file's name may hold spaces and prose may follow it: the longest
        // one that is really there.
        let named = path_on[prefix.len()..].split_once('/').and_then(|(from, name_on)| {
            let dir = owner_dir(root, from).ok()?;
            let name = fs::read_dir(dir)
                .ok()?
                .flatten()
                .filter_map(|file| file.file_name().into_string().ok())
                .filter(|name| name_on.starts_with(name.as_str()))
                .max_by_key(String::len)?;
            Some(path_on[..prefix.len() + from.len() + 1 + name.len()].to_string())
        });
        // One already moved out of the front door's folder is not there now.
        let known = moved.keys().filter(|old| path_on.starts_with(old.as_str())).cloned();
        let old = known.chain(named).max_by_key(String::len);
        let Some(old) = old else {
            out.push_str(&prefix);
            rest = &path_on[prefix.len()..];
            continue;
        };
        let new = moved.entry(old.clone()).or_insert_with(|| import_into(root, owner, &old).map_or_else(|_| old.clone(), |saved| saved.path));
        out.push_str(new);
        rest = &path_on[old.len()..];
    }
    out.push_str(rest);
    out
}

/// Remove an owner's whole attachment directory. Called when the session or
/// the chat is deleted, so its files don't outlive what referenced them.
/// Best-effort: a missing directory is success.
pub fn delete_attachments(app: &tauri::AppHandle, owner: &str) {
    if let Ok(root) = attachments_root(app) {
        delete_attachments_in(&root, owner);
    }
}

fn delete_attachments_in(root: &Path, owner: &str) {
    let Ok(dir) = owner_dir(root, owner) else {
        return;
    };
    if let Err(e) = fs::remove_dir_all(&dir) {
        if e.kind() != std::io::ErrorKind::NotFound {
            tracing::warn!(error = %e, dir = %dir.display(), "failed to delete attachments");
        }
    }
}

/// The once-per-boot sweep of files no delete will ever reach (`postboot`):
/// what the front door, the terminals and the code reviews left behind, once old.
pub fn prune_attachments(app: &tauri::AppHandle) {
    if let Ok(root) = attachments_root(app) {
        let removed = prune_unowned_in(&root, std::time::SystemTime::now());
        if removed > 0 {
            tracing::info!(removed, "pruned old attachments nothing owns");
        }
    }
}

fn prune_unowned_in(root: &Path, now: std::time::SystemTime) -> usize {
    let mut removed = 0;
    for dir in fs::read_dir(root).into_iter().flatten().flatten() {
        let name = dir.file_name();
        let name = name.to_string_lossy();
        if name != HOME_OWNER && !UNOWNED.iter().any(|prefix| name.starts_with(prefix)) {
            continue;
        }
        for file in fs::read_dir(dir.path()).into_iter().flatten().flatten() {
            let old = file
                .metadata()
                .and_then(|m| m.modified())
                .is_ok_and(|at| now.duration_since(at).is_ok_and(|age| age > UNOWNED_MAX_AGE));
            if old && fs::remove_file(file.path()).is_ok() {
                removed += 1;
            }
        }
        // Only an emptied folder goes: `remove_dir` refuses any other.
        let _ = fs::remove_dir(dir.path());
    }
    removed
}

/// Move a session's attachment directory when its id changes (`rekey_session`).
/// Without this, comments carried onto the live id would point at a directory
/// named after the dead one. The stored `path` strings are rewritten in step by
/// `Database::rekey_attachment_paths` — the two must always be called together.
pub fn rekey_session_attachments(app: &tauri::AppHandle, old_id: &str, new_id: &str) {
    let (Ok(old_dir), Ok(new_dir)) = (attachment_dir(app, old_id), attachment_dir(app, new_id))
    else {
        return;
    };
    if old_dir == new_dir {
        return;
    }
    // `attachment_dir` just created `new_dir`; a rename onto an existing empty
    // directory is fine on macOS/Linux, and any failure is non-fatal (the old
    // paths keep working — they simply live under the previous id).
    if let Err(e) = fs::rename(&old_dir, &new_dir) {
        if e.kind() != std::io::ErrorKind::NotFound {
            tracing::warn!(error = %e, "failed to move session attachments on rekey");
        }
    }
}

/// The user's home directory — where new shells spawn (see `pty_spawn`). The
/// explorer uses it to avoid surfacing a terminal sitting in $HOME as a
/// "project" folder. Returns `None` if $HOME is unset.
#[tauri::command]
pub fn home_dir() -> Option<String> {
    std::env::var("HOME").ok().filter(|d| !d.is_empty())
}

/// Basename of a path, used by the frontend's folder-tab labels. Kept here so
/// the trimming rules live next to the listing logic.
#[allow(dead_code)]
fn basename(path: &str) -> String {
    Path::new(path)
        .file_name()
        .map(|n| n.to_string_lossy().into_owned())
        .unwrap_or_else(|| path.to_string())
}

#[cfg(test)]
mod tests {
    use super::*;

    fn entry(name: &str, is_dir: bool) -> DirEntry {
        DirEntry {
            name: name.to_string(),
            path: format!("/root/{name}"),
            is_dir,
        }
    }

    fn attachments_scratch(name: &str) -> std::path::PathBuf {
        let root = std::env::temp_dir().join(format!("redline-att-{name}-{}", uuid::Uuid::new_v4()));
        fs::create_dir_all(&root).unwrap();
        root
    }

    #[test]
    fn an_owner_that_is_not_a_plain_name_is_refused() {
        let root = Path::new("/data/attachments");
        for ok in ["home", "chat-6f1c", "browse-tab-1", "5a0e6b6e-0000-4000-8000-000000000000"] {
            assert_eq!(owner_dir(root, ok).unwrap(), root.join(ok));
        }
        for bad in ["", ".", "..", "../s1", "a/b", "/etc", r"a\b", "chat-\u{0}x", " chat", ".hidden", "chat-1/../../x"] {
            assert!(owner_dir(root, bad).is_err(), "{bad:?} was accepted");
        }
    }

    #[test]
    fn a_dropped_file_is_copied_to_its_chat_and_goes_with_it() {
        let root = attachments_scratch("import");
        let outside = attachments_scratch("source");
        let shot = outside.join("Screenshot 1.png");
        fs::write(&shot, b"one").unwrap();

        let saved = import_into(&root, "chat-a", &shot.to_string_lossy()).unwrap();
        assert_eq!(Path::new(&saved.path), root.join("chat-a/Screenshot 1.png"));
        assert_eq!((saved.mime.as_str(), saved.bytes), ("image/png", 3));
        // macOS deletes the original; the copy stays, and stays one copy.
        fs::remove_file(&shot).unwrap();
        assert_eq!(import_into(&root, "chat-a", &saved.path).unwrap().path, saved.path);
        assert_eq!(fs::read_dir(root.join("chat-a")).unwrap().count(), 1);
        // A second chat's copy is its own, and the first's folder is all its
        // agent is given.
        import_into(&root, "chat-b", &saved.path).unwrap();
        assert_eq!(read_args_in(&root, "chat-a"), ["--add-dir".to_string(), root.join("chat-a").to_string_lossy().into_owned()]);
        assert!(read_args_in(&root, "chat-none").is_empty());
        assert!(read_args_in(&root, "../chat-a").is_empty());

        delete_attachments_in(&root, "chat-a");
        assert!(!root.join("chat-a").exists());
        assert!(root.join("chat-b/Screenshot 1.png").exists());
        // Nothing to delete, and nothing outside to reach.
        delete_attachments_in(&root, "chat-a");
        delete_attachments_in(&root, "..");
        delete_attachments_in(&root, "");
        assert!(root.join("chat-b").exists());

        assert!(import_into(&root, "chat-a", &outside.to_string_lossy()).is_err(), "a folder");
        assert!(import_into(&root, "../chat-a", &saved.path).is_err());
        let _ = fs::remove_dir_all(&root);
        let _ = fs::remove_dir_all(&outside);
    }

    #[test]
    fn what_the_front_door_held_moves_to_the_chat_it_started() {
        let root = attachments_scratch("home");
        fs::create_dir_all(root.join("home")).unwrap();
        let held = root.join("home/pasted-image.png");
        fs::write(&held, b"x").unwrap();
        let saved = import_into(&root, "chat-a", &held.to_string_lossy()).unwrap();
        assert!(!held.exists());
        assert!(Path::new(&saved.path).starts_with(root.join("chat-a")));
        let _ = fs::remove_dir_all(&root);
    }

    #[test]
    fn only_old_files_nothing_owns_are_swept() {
        let root = attachments_scratch("prune");
        for owner in ["home", "agent-3", "review-r1", "chat-a", "5a0e6b6e"] {
            fs::create_dir_all(root.join(owner)).unwrap();
            fs::write(root.join(owner).join("a.png"), b"x").unwrap();
        }
        let now = std::time::SystemTime::now();
        assert_eq!(prune_unowned_in(&root, now), 0, "still fresh");
        assert_eq!(prune_unowned_in(&root, now + UNOWNED_MAX_AGE * 2), 3);
        assert!(!root.join("home").exists() && !root.join("agent-3").exists() && !root.join("review-r1").exists());
        assert!(root.join("chat-a/a.png").exists() && root.join("5a0e6b6e/a.png").exists());
        let _ = fs::remove_dir_all(&root);
    }

    #[test]
    fn an_old_picture_is_kept_as_long_as_a_new_one() {
        let root = attachments_scratch("old");
        let outside = attachments_scratch("old-source");
        let photo = outside.join("photo.png");
        fs::write(&photo, b"x").unwrap();
        let now = std::time::SystemTime::now();
        fs::File::open(&photo).unwrap().set_modified(now - UNOWNED_MAX_AGE * 5).unwrap();
        let saved = import_into(&root, "home", &photo.to_string_lossy()).unwrap();
        assert_eq!(prune_unowned_in(&root, now), 0);
        assert!(Path::new(&saved.path).exists());
        assert_eq!(prune_unowned_in(&root, now + UNOWNED_MAX_AGE * 2), 1);
        let _ = fs::remove_dir_all(&root);
        let _ = fs::remove_dir_all(&outside);
    }

    #[test]
    fn a_messages_files_follow_it_to_what_it_becomes() {
        let root = attachments_scratch("adopt");
        for (owner, name) in [("chat-a", "Shot at 8.00 PM.png"), ("chat-a", "Shot"), ("home", "held.png")] {
            fs::create_dir_all(root.join(owner)).unwrap();
            fs::write(root.join(owner).join(name), name).unwrap();
        }
        let at = |rest: &str| root.join(rest).display().to_string();
        let text = format!(
            "Match this.\n\nContext:\n- {shot}\n- {held}\n- {gone}\n- /etc/hosts\n\nAgain: {shot}, and {held}.",
            shot = at("chat-a/Shot at 8.00 PM.png"), held = at("home/held.png"), gone = at("chat-a/gone.png"),
        );
        let adopted = adopt_in(&root, "draft-1", &text);
        assert_eq!(adopted, text.replace(&at("chat-a/Shot at"), &at("draft-1/Shot at")).replace(&at("home/"), &at("draft-1/")));
        assert_eq!(fs::read_dir(root.join("draft-1")).unwrap().count(), 2, "one copy each");
        // The chat goes; what the draft names stays.
        delete_attachments_in(&root, "chat-a");
        assert!(root.join("draft-1/Shot at 8.00 PM.png").exists() && root.join("draft-1/held.png").exists());
        assert_eq!(adopt_in(&root, "draft-1", &adopted), adopted, "already its own");
        assert_eq!(adopt_in(&root, "../x", &adopted), adopted, "a bad owner changes nothing");
        assert_eq!(adopt_in(&root, "draft-1", "no files"), "no files");
        let _ = fs::remove_dir_all(&root);
    }

    #[test]
    fn attachment_path_is_confined_to_its_directory() {
        // `attachment_path` is the security boundary for both capture routes:
        // the filename comes from a dropped file or a paste, and a name
        // carrying separators must never place the copy outside `dir`.
        let dir = std::path::Path::new("/data/attachments/s1");
        for hostile in [
            "../../etc/passwd",
            "/etc/passwd",
            r"..\..\windows\system32\evil.exe",
            "/abs/path/ui-mock.png",
        ] {
            let p = attachment_path(dir, hostile);
            assert_eq!(
                p.parent(),
                Some(dir),
                "{hostile} escaped the attachment directory"
            );
            assert!(!p.to_string_lossy().contains(".."));
        }
        // A lone `..` has no usable basename at all — it must not become a
        // directory component either.
        assert_eq!(
            attachment_path(dir, "..").file_name().unwrap(),
            "attachment"
        );
        // An ordinary name passes through untouched.
        assert_eq!(
            attachment_path(dir, "ui-mock.png").file_name().unwrap(),
            "ui-mock.png"
        );
    }

    #[test]
    fn mime_is_derived_from_the_extension() {
        assert_eq!(mime_for("shot.PNG"), "image/png");
        assert_eq!(mime_for("photo.jpeg"), "image/jpeg");
        assert_eq!(mime_for("notes.md"), "text/markdown");
        // Unknown / extension-less degrades rather than failing the capture.
        assert_eq!(mime_for("archive.xyz"), "application/octet-stream");
        assert_eq!(mime_for("Makefile"), "application/octet-stream");
    }

    #[test]
    fn describe_reports_the_stored_name_not_the_requested_one() {
        // De-duplication renames the file on disk; the chip must show what was
        // actually written, or "remove" and the payload would disagree.
        let d = describe(
            std::path::Path::new("/data/attachments/s1/ui-mock (1).png"),
            2048,
        );
        assert_eq!(d.name, "ui-mock (1).png");
        assert_eq!(d.mime, "image/png");
        assert_eq!(d.bytes, 2048);
        assert_eq!(d.path, "/data/attachments/s1/ui-mock (1).png");
    }

    #[test]
    fn sorts_dirs_first_then_case_insensitive_name() {
        let mut entries = vec![
            entry("README.md", false),
            entry("src", true),
            entry("Cargo.toml", false),
            entry("assets", true),
            entry(".git", true),
        ];
        sort_entries(&mut entries);
        let order: Vec<&str> = entries.iter().map(|e| e.name.as_str()).collect();
        assert_eq!(
            order,
            vec![".git", "assets", "src", "Cargo.toml", "README.md"]
        );
    }
}
