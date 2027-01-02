INSERT INTO tail_state (project_id, slug, session_id, native_session_id, runtime_generation, path,
  offset_bytes, size_bytes, mtime_ms, ino, content_digest, fold_schema, state)
VALUES (:project_id, :slug, :session_id, :native_session_id, :runtime_generation, :path,
        :offset_bytes, :size_bytes, :mtime_ms, :ino, :content_digest, :fold_schema, :state)
ON CONFLICT(project_id, slug) DO UPDATE SET
  session_id = excluded.session_id,
  native_session_id = excluded.native_session_id,
  runtime_generation = excluded.runtime_generation,
  path = excluded.path,
  offset_bytes = excluded.offset_bytes,
  size_bytes = excluded.size_bytes,
  mtime_ms = excluded.mtime_ms,
  ino = excluded.ino,
  content_digest = excluded.content_digest,
  fold_schema = excluded.fold_schema,
  state = excluded.state
