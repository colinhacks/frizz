-- `alsoFrom` is a second state the answer may land on, for a card the worker withdrew while the human was
-- answering it, and `spec` the words they answered when it was reworded since.
UPDATE thread_question SET state = 'answered', answer = :answer, settled_at = :atMs, spec = COALESCE(:spec::nullable(text), spec)
WHERE project_id = :project_id AND id = :id AND state IN ('open', :alsoFrom)
RETURNING 1 AS written
