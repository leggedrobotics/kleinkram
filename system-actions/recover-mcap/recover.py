import os
import subprocess
import sys
from pathlib import Path


def main():
    api_key = os.environ.get("KLEINKRAM_API_KEY")
    mission_uuid = os.environ.get("KLEINKRAM_MISSION_UUID")
    file_uuid = os.environ.get("KLEINKRAM_FILE_UUID")

    if not api_key:
        print("Error: KLEINKRAM_API_KEY environment variable is required", file=sys.stderr)
        sys.exit(1)
    if not mission_uuid:
        print("Error: KLEINKRAM_MISSION_UUID environment variable is required", file=sys.stderr)
        sys.exit(1)

    input_dir = Path("/data/input")
    output_dir = Path("/data/output")
    input_dir.mkdir(parents=True, exist_ok=True)
    output_dir.mkdir(parents=True, exist_ok=True)

    print(f"Starting recovery for mission {mission_uuid} (file: {file_uuid or 'all corrupted'})")

    # Download corrupted files
    download_cmd = [
        "klein",
        "download",
        "--dest",
        str(input_dir),
        "--include-corrupt-files",
        "--allow-corrupt",
        "--create-dirs",
        "--overwrite",
    ]
    if file_uuid:
        download_cmd.append(file_uuid)
    else:
        download_cmd.extend(["-m", mission_uuid])

    try:
        subprocess.run(download_cmd, check=True)
    except subprocess.CalledProcessError as e:
        print(f"Download failed: {e}", file=sys.stderr)
        sys.exit(1)

    mcap_files = list(input_dir.rglob("*.mcap"))
    if not mcap_files:
        print("No MCAP files found to recover.")
        return

    failed = 0
    for mcap_file in mcap_files:
        print(f"Processing {mcap_file.name}...")

        # Run mcap doctor to inspect input
        print("--- Running mcap doctor on input file ---")
        subprocess.run(["mcap", "doctor", str(mcap_file)], check=False)

        # Same name as the original, so the upload below becomes a new
        # version of the corrupted file instead of a file next to it.
        recovered_path = output_dir / mcap_file.name

        # Run mcap recover
        print(f"--- Recovering {mcap_file.name} ---")
        recover_cmd = ["mcap", "recover", "-o", str(recovered_path), str(mcap_file)]
        recover_result = subprocess.run(recover_cmd)

        # mcap recover exits with 0 on full recovery, or 3 if records were discarded/truncated (lossy recovery)
        if recover_result.returncode not in (0, 3) or not recovered_path.exists() or recovered_path.stat().st_size == 0:
            print(f"mcap recover failed for {mcap_file.name} (exit code: {recover_result.returncode})", file=sys.stderr)
            failed += 1
            continue

        # Run mcap doctor on recovered file
        print("--- Running mcap doctor on recovered file ---")
        subprocess.run(["mcap", "doctor", str(recovered_path)], check=False)

        # The corrupted version stays in the file's history.
        print(f"--- Uploading {mcap_file.name} as a new version ---")
        upload_cmd = [
            "klein",
            "upload",
            "-m",
            mission_uuid,
            "--new-version",
            str(recovered_path),
        ]
        upload_result = subprocess.run(upload_cmd)
        if upload_result.returncode != 0:
            print(f"Failed to upload the recovered {mcap_file.name}", file=sys.stderr)
            sys.exit(upload_result.returncode)

        print(f"Successfully recovered {mcap_file.name}")

    if failed:
        print(f"{failed} of {len(mcap_files)} file(s) could not be recovered", file=sys.stderr)
        sys.exit(1)


if __name__ == "__main__":
    main()
