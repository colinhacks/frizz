-- Which projects own a thread by this slug: the one read that is meant to see every project.
SELECT DISTINCT project_id FROM session WHERE slug = :slug
