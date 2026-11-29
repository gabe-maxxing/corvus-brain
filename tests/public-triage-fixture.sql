-- Minimal contract of the separate MCP migration. CI creates a disposable DB.
CREATE SCHEMA intake;
CREATE TABLE intake.dumps(id uuid, received_at timestamptz, topic text, body text, contact text);
CREATE VIEW intake.triage_input AS SELECT id,received_at,topic,body FROM intake.dumps;
CREATE TABLE intake.daily_reports(day date primary key, report jsonb not null, notified_at timestamptz);
CREATE ROLE triage_test LOGIN;
GRANT USAGE ON SCHEMA intake TO triage_test;
GRANT SELECT ON intake.triage_input TO triage_test;
GRANT SELECT,INSERT,UPDATE ON intake.daily_reports TO triage_test;
