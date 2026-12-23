//! Loading a native library at run time, with the libraries of its own that lie beside it.

use std::path::Path;

use libloading::Library;

/// Loads the library at `path`, after those of `beside` that lie in its folder; why not, with the file that would not
/// load.
pub(crate) fn open(path: &Path, beside: &[&str]) -> Result<Library, String> {
    // Windows needs a whole path with backslashes to look beside it.
    let path = std::path::absolute(path).unwrap_or_else(|_| path.to_path_buf());
    // Loaded first by their whole paths, so that whether the system's search finds them does not matter.
    let _dependencies = path
        .parent()
        .into_iter()
        .flat_map(|folder| beside.iter().map(move |name| folder.join(name)))
        .filter(|file| file.is_file())
        .map(|file| load(&file))
        .collect::<Result<Vec<_>, _>>()?;
    load(&path)
}

fn load(file: &Path) -> Result<Library, String> {
    #[cfg(windows)]
    {
        use libloading::os::windows;
        // SAFETY: loading a speech library and its own runs no code of ours; their initialisers are those of the C++
        // runtime.
        unsafe { windows::Library::load_with_flags(file, windows::LOAD_WITH_ALTERED_SEARCH_PATH) }
            .map(Library::from)
            .map_err(|error| unloaded(&error, file))
    }
    #[cfg(not(windows))]
    {
        // SAFETY: as above.
        unsafe { Library::new(file) }.map_err(|error| unloaded(&error, file))
    }
}

/// The system's error is the source: without it "LoadLibraryExW failed" says nothing.
pub(crate) fn unloaded(error: &libloading::Error, file: &Path) -> String {
    let why =
        std::error::Error::source(error).map_or_else(String::new, |source| format!(": {source}"));
    let there = if file.is_file() { "" } else { ", not found" };
    format!("{error}{why} ({}{there})", file.display())
}
