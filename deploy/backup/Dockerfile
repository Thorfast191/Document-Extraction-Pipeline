# pg_dump must match the database version, so this starts from the same image.
FROM postgres:18.7-trixie
RUN apt-get update && apt-get install -y --no-install-recommends age ca-certificates && rm -rf /var/lib/apt/lists/*
COPY --from=rclone/rclone:1.76.1 /usr/local/bin/rclone /usr/local/bin/
COPY backup.sh restore.sh /usr/local/bin/
RUN chmod 755 /usr/local/bin/backup.sh /usr/local/bin/restore.sh && mkdir -p /data/storage /data/status && chown -R 1000:1000 /data
# The same user as the app, so it can read the files and write its result.
USER 1000:1000
ENV HOME=/tmp
ENTRYPOINT []
CMD ["backup.sh", "daily"]
