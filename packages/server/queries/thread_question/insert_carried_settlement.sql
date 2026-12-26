INSERT INTO thread_question (
  project_id, id, thread_slug, spec, state, answer, delivered, handle, carried_handle, carried_spec,
  asked_at, settled_at
)
VALUES (
  :project_id, :id, :slug, :spec, :state, :answer, 0, NULL, :carriedHandle, :carriedSpec, :askedAtMs,
  :settledAtMs
)
