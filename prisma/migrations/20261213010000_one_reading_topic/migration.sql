-- One reading topic (owner 2026-12-13). A lesson's level is its own column, so
-- reading topics split by level only repeated it, and "Reading Basic" held both
-- Mất gốc and Cơ bản lessons. A second run changes nothing and an empty
-- database is left alone.

UPDATE "Quiz" q SET "practiceTopicId" = keep."id"
FROM "PracticeTopic" t,
  (SELECT "id" FROM "PracticeTopic" WHERE "name" = 'Reading Basic' AND "category" = 'BILINGUAL_LEVEL' ORDER BY "id" LIMIT 1) keep
WHERE q."practiceTopicId" = t."id" AND t."category" = 'BILINGUAL_LEVEL'
  AND t."name" IN ('Reading Intermediate', 'Reading Advanced');

-- The two emptied rows. Only a quiz refers to a topic.
DELETE FROM "PracticeTopic" t
WHERE t."category" = 'BILINGUAL_LEVEL' AND t."name" IN ('Reading Intermediate', 'Reading Advanced')
  AND NOT EXISTS (SELECT 1 FROM "Quiz" q WHERE q."practiceTopicId" = t."id");

UPDATE "PracticeTopic" SET "name" = 'Reading', "vietnameseName" = 'Đọc hiểu'
WHERE "name" = 'Reading Basic' AND "category" = 'BILINGUAL_LEVEL';
