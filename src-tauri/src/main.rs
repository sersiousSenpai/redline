// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Yusuf Al-Bazian
// Prevents additional console window on Windows in release, DO NOT REMOVE!!
#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

fn main() {
    let mut args = std::env::args().skip(1);
    if args.next().as_deref() == Some("--codex-resume-read-only") {
        let (Some(socket), Some(thread_id)) = (args.next(), args.next()) else {
            eprintln!("Expected a Codex socket and thread ID.");
            std::process::exit(2);
        };
        if let Err(error) = redline_lib::resume_read_only(&socket, &thread_id) {
            eprintln!("Could not restore the Codex plan for read-only review: {error}");
            std::process::exit(1);
        }
        return;
    }
    redline_lib::run()
}
