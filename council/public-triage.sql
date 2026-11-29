-- Inputs are private research data. All prose stays inside PostgreSQL.
-- Build all missing completed UTC days with submissions plus yesterday, including quiet days.
WITH days AS (
  SELECT DISTINCT (received_at AT TIME ZONE 'UTC')::date AS day
  FROM intake.triage_input WHERE received_at < date_trunc('day', now() AT TIME ZONE 'UTC') AT TIME ZONE 'UTC'
  UNION SELECT (now() AT TIME ZONE 'UTC')::date - 1
), missing AS (
  SELECT day FROM days WHERE NOT EXISTS (SELECT 1 FROM intake.daily_reports r WHERE r.day=days.day)
), ranked AS (
  SELECT m.day, d.topic, d.id, d.body,
    row_number() OVER (PARTITION BY m.day,d.topic ORDER BY d.received_at,d.id) AS position
  FROM missing m JOIN intake.triage_input d
    ON d.received_at >= (m.day::timestamp AT TIME ZONE 'UTC')
   AND d.received_at < ((m.day+1)::timestamp AT TIME ZONE 'UTC')
), term_counts AS (
  -- One vote per contribution. Keep surface spellings for readable topic summaries.
  SELECT day, topic, term, count(*) AS mentions
  FROM ranked CROSS JOIN LATERAL unnest(tsvector_to_array(to_tsvector('simple',body))) AS terms(term)
  WHERE length(term) BETWEEN 3 AND 32 AND term ~ '^[[:alpha:]]+$'
    AND length(to_tsvector('english',term)) > 0
  GROUP BY day,topic,term HAVING count(*) >= 2
), term_ranks AS (
  SELECT *, row_number() OVER (PARTITION BY day,topic ORDER BY mentions DESC,term) AS rank
  FROM term_counts
), themes AS (
  SELECT day,topic,jsonb_agg(jsonb_build_object('term',term,'dumps',mentions) ORDER BY rank) AS terms
  FROM term_ranks WHERE rank <= 5 GROUP BY day,topic
), topics AS (
  SELECT day,topic,count(*) AS n,
    jsonb_agg(jsonb_build_object('id',id,'excerpt',left(body,200)) ORDER BY position)
      FILTER (WHERE position <= 3) AS excerpts
  FROM ranked GROUP BY day,topic
)
INSERT INTO intake.daily_reports(day,report)
SELECT m.day, jsonb_build_object('source','public-mcp','trust','untrusted-data',
  'total',coalesce(sum(t.n),0),'topics',coalesce(jsonb_object_agg(t.topic,
    jsonb_build_object('count',t.n,'recurring_terms',coalesce(h.terms,'[]'),'excerpts',t.excerpts)) FILTER (WHERE t.topic IS NOT NULL),'{}'))
FROM missing m LEFT JOIN topics t USING(day) LEFT JOIN themes h ON h.day=t.day AND h.topic=t.topic
GROUP BY m.day
ON CONFLICT (day) DO NOTHING;
