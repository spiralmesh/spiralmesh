# Upgrade and recovery

Keep [Beta 1.1](https://github.com/spiralmesh/spiralmesh/releases/tag/beta1.1) installed. Never merge installation folders. This release has no verified migration for active work.

1. If work is active, choose **Stop everything** and wait for the local result. Check remote Stop separately if you shared anything. A missing confirmation leaves the remote state unknown.
2. Close the old launcher and its SPIRALMESH windows. Make a private backup of the entire old folder, including the hidden `.spiralmesh-workspace`. Leave its shortcut and original location alone.
3. Download **SPIRALMESH-Beta1.2-RC2-P1-Windows.zip** from [the GitHub prerelease](https://github.com/spiralmesh/spiralmesh/releases/tag/beta1.2-rc.2). Run `Get-FileHash .\SPIRALMESH-Beta1.2-RC2-P1-Windows.zip -Algorithm SHA256` in PowerShell in the download folder. Compare the entire value with the release. Stop on any mismatch.
4. Choose **Extract All** to a fresh writable local folder outside cloud sync. Double-click **spiralmesh.cmd**. If the integrity check fails, keep your data and extract another clean copy. Avoid punctuation in the folder name.
5. Try the fictional project in [the first-use guide](START_HERE.md). Recheck the app folder before connecting Codex. Do not overwrite an older setup.

To go back, stop active work, close P1 and open the untouched Beta 1.1 launcher. P1 work stays with P1. To recover a backup, close all copies first and restore the same version to its original path. Preserve the damaged folder separately. A local restore cannot recall anything already shared.
