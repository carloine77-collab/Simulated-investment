# Market snapshot archive

This directory stores immutable copies of previous complete market snapshots.

Archive naming: `YYYY-MM-DD__snapshot-id.json` (snapshot ID must be unique).

Before replacing `../market-snapshot.json` during a manual market-data refresh:

1. Copy the complete previous JSON file into this directory.
2. Add its path, snapshot ID, exchange market date, retrieval time, sources, and quote count to `../snapshot-archive-manifest.json`.
3. Never overwrite an existing archive. If a snapshot is corrected, retain the original and add a new archive entry.
4. Validate the new snapshot against the security master before allowing it to become the current snapshot.

GitHub Pages is static hosting. The browser cannot commit files back to this repository; archiving is performed in the same repository update that publishes a new manually collected snapshot.
