# Catalog project profile

Import a JSON array of 1–40 items in the job screen. Each row has a title of up to 100 characters and a description of up to 240. The normalized JSON must fit in 16 KiB. The adjacent `catalog-items.json` is a valid example. The owner chooses the exact empty-search message and reset-button label, up to 120 characters each.

The exported site reads the job's rows from `catalog-items.json` and its labels from `catalog-settings.json`. Each run materializes a new directory with the fixed HTML, CSS, modules and checker. The worker supplies only two settings as JSON. The checker loads the same catalog module as the browser and checks matching rows, the empty state, and reset against the approved labels and original row order. The job records the command, results, file hashes, and copies of the exact public files. Item text stays local in this workflow; the downloaded site and the owner's exported receipt both include it.

The child process may read the project directory. It cannot write files, start child processes or workers, use native add-ons, or access the network. Imported scripts, shell commands and dependencies are unsupported.
