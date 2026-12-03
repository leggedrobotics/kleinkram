# Pinned: `latest` moved to Python 3.15, where lz4 and zstandard ship no wheels
# yet, so pip compiled them from source for ~150 s on every CI run.
FROM python:3.14-slim

# COPY CLI code to the container
COPY ./../../../../cli /cli

# install requirements
RUN pip install /cli

# copy entrypoint and make it executable
COPY ./backend/tests/actions/file-hash/entrypoint.sh /entrypoint.sh
RUN chmod +x /entrypoint.sh

# set entrypoint
ENTRYPOINT ["/entrypoint.sh"]
