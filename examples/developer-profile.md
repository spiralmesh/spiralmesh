# Static project repair profile

The two local fixtures are a neighborhood seed exchange and a community tool library. Both are synthetic applications with independently broken search logic. Their initial defects differ. The seed exchange combines its search and category conditions with OR. The tool library ignores its category altogether. Each reset preserves one stale control. Import one of the two example folders through Open project to see its original checks.

## Supported imports

Select a folder containing these five UTF-8 files without byte-order marks directly inside it. The service works on a copy. Files are limited to 32 KiB each and 64 KiB combined. Application logic has a 12,000-byte limit.

| File | Accepted content |
| --- | --- |
| `index.html` | A document with local stylesheet and three deferred classic-script references in the supplied order. The filter uses labelled controls `#query`, `#category`, `#reset`, result count `#summary` and list `#results`. Examples show the supported markup. |
| `style.css` | Basic class, element or ID selectors with local typography, layout, colors and spacing. CSS imports, functions and URLs are outside the profile. |
| `items.js` | A single `const CATALOG_ITEMS = [...];` declaration containing a JSON array of 2–80 records across at least two categories. Each record has a unique ASCII ID (letters, numbers, underscore, dot or hyphen, at most 48 characters), title (100), description (320) and category (80). |
| `app.js` | The worker may patch this file. It contains two classic JavaScript functions, `matches(item, query, category)` and `resetFilters(query, category)`. Supported expressions use local constants, item fields, strings, object literals with the two reset fields, strict comparisons, boolean or conditional expressions, concatenation, and `trim`, `toLowerCase` and `includes`. The supplied functions demonstrate the grammar. |
| `ui.js` | The example client wires the controls to the two pure functions and renders item text. Its content is verified at import. Both LF and CRLF are supported. |

Choose one supported request. Both make search respect category, clear both controls on reset and preserve IDs and data. One searches titles and descriptions; the other searches titles only. The selection binds the acceptance checks before a worker acts. Original files, including original line endings, are retained in the job. A completed site ZIP can be extracted and opened from its index.html on the same computer. All assets are local. No framework, package installation or server is required to open these example sites.

## What executes

A positive syntax parser constrains the patchable functions. The runner materializes the imported files and reads the exact bytes back. A separately launched Node process executes that `app.js` for real cases drawn from the imported rows and additional synthetic comparison rows. The oracle checks search results, maintained category filtering, reset behavior, unchanged data bytes and item IDs. The worker cannot upload its own checks. Hashes cover the accepted request, original file set and checking code. Execution records include each delivered file hash, the check process exit, observed differences and the isolation probe results.

The runner uses the bundled Node runtime (26.14.0 on Windows x64 and Linux x64), a five-second deadline, a 48 MiB heap, no provider environment, no network or write permission and read permission only for the fresh check directory. Its child verifies denial of reading and opening a harmless outside canary for writing, and denial of a loopback connection. The preview embeds the validated original UI and data with the patched source on a separate preview surface. Its content-security policy allows the exact script and style hashes and denies all network connections. Browser checks exercise the controls separately from the search-function oracle.

The profile cannot run arbitrary Node projects, external scripts, extra application files or an arbitrary existing browser client. Stand-in worker implementations diagnose and patch the two included fixture defects deterministically. Their success is controlled engineering evidence; live cross-provider performance requires a separately approved job.
