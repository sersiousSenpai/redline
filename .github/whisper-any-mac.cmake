# SPDX-License-Identifier: Apache-2.0
# Copyright 2026 Yusuf Al-Bazian
#
# whisper.cpp tunes itself to the machine that builds it. On GitHub's macos-15
# Macs that breaks the build: the compiler announces i8mm, then refuses to
# compile it. It is wrong for a download too, which runs on other Macs. The
# workflows hand this file over as CMAKE_PROJECT_INCLUDE_BEFORE, because
# whisper-rs-sys passes on CMAKE_* and WHISPER_* but not GGML_NATIVE itself.
set(GGML_NATIVE OFF CACHE BOOL "Build for any Mac, not this one" FORCE)
