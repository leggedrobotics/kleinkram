# Recover MCAP Action

System action behind the MCAP recovery of corrupted files. It downloads the
corrupted file (`KLEINKRAM_FILE_UUID`, or every MCAP file of the mission when
that is not set), inspects it with `mcap doctor`, rebuilds what is still
readable with `mcap recover` and uploads the result with
`klein upload --new-version` under the same name. The recovered content becomes
the current version of the file. Kleinkram marks the corrupted version
"Keep forever" when it starts the recovery, so the original recording stays in
the file's history and is never deleted automatically.

The action fails if a file could not be recovered, so the run shows up as
failed in the UI and can be retried.

The image is built by `.github/workflows/build-system-actions.yml` and
referenced by the `recover-mcap` system template
(`rslethz/action:recover-mcap-latest`). See `docs/usage/actions/` for how the
recovery is triggered.
