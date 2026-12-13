-- Content review 2026-12-13: wrong or unfinished practice content, and the
-- level tags left in stored titles (the level has its own column). UPDATE only;
-- every statement is guarded by the old value, so a second run changes nothing
-- and an empty database is left alone.

-- 1. Titles without their level tag, and the history copies of those titles.
CREATE TEMP TABLE "_title_map" ("old" text PRIMARY KEY, "new" text NOT NULL);
INSERT INTO "_title_map" ("old", "new") VALUES
  ('Describe a Picture B1 — Office Entrance', 'Office Entrance'),
  ('Describe a Picture B1 — Office Meeting', 'Office Meeting'),
  ('Describe a Picture B1 — Shop Delivery', 'Shop Delivery'),
  ('Describe a Picture B1 — Supermarket Checkout', 'Supermarket Checkout'),
  ('Describe a Picture B1 — Train Station', 'Train Station'),
  ('Dịch câu: Đồ ăn (A1)', 'Dịch câu: Đồ ăn'),
  ('Dịch câu: Gia đình (A1)', 'Dịch câu: Gia đình'),
  ('Dịch câu: Mua sắm (A2)', 'Dịch câu: Mua sắm'),
  ('Dịch câu: Ở trường (A1)', 'Dịch câu: Ở trường'),
  ('Dịch câu: Sức khỏe (A2)', 'Dịch câu: Sức khỏe'),
  ('Dịch câu: Thói quen hằng ngày (A1)', 'Dịch câu: Thói quen hằng ngày'),
  ('Hội thoại A1 — A Software Team Stand-up Meeting', 'A Software Team Stand-up Meeting'),
  ('Hội thoại A1 — Explaining a Refund Policy', 'Explaining a Refund Policy'),
  ('Hội thoại A1 — Ordering Office Supplies', 'Ordering Office Supplies'),
  ('Hội thoại A2 — Booking a City Tour', 'Booking a City Tour'),
  ('Hội thoại A2 — Borrowing Books from the University Library', 'Borrowing Books from the University Library'),
  ('Hội thoại A2 — Gọi món tại quán cà phê', 'Gọi món tại quán cà phê'),
  ('Hội thoại A2 — Shopping at the Supermarket', 'Shopping at the Supermarket'),
  ('Hội thoại B1 — Lên kế hoạch dự án', 'Lên kế hoạch dự án'),
  ('Hội thoại B1 — Setting Up a New Laptop', 'Setting Up a New Laptop'),
  ('Hội thoại B1 — Welcoming a New Colleague', 'Welcoming a New Colleague'),
  ('Hội thoại B2 — Choosing the Right Laptop', 'Choosing the Right Laptop'),
  ('Hội thoại B2 — Hỗ trợ khách hàng', 'Hỗ trợ khách hàng'),
  ('Hội thoại B2 — Ordering Dinner at an Upscale Bistro', 'Ordering Dinner at an Upscale Bistro'),
  ('Hội thoại C1 — A Visit to the Specialist', 'A Visit to the Specialist'),
  ('Hội thoại C1 — Joining an Advanced Study Group', 'Joining an Advanced Study Group'),
  ('Information Response B1 — Library Hours', 'Library Hours'),
  ('Information Response B2 — Airport Shuttle', 'Airport Shuttle'),
  ('Information Response B2 — Evening Course', 'Evening Course'),
  ('Information Response B2 — Office Move', 'Office Move'),
  ('Information Response B2 — Seminar Schedule', 'Seminar Schedule'),
  ('Listening A1 — Essential Everyday English', 'Essential Everyday English'),
  ('Listening A2 — Everyday Communication', 'Everyday Communication'),
  ('Listening A2 — Travel & Services', 'Travel & Services'),
  ('Listening B1 — Work & Meetings', 'Work & Meetings'),
  ('Listening B1 — Workplace Conversations', 'Workplace Conversations'),
  ('Listening B2 — Inference & Intent', 'Inference & Intent'),
  ('Nghe chép A1 — Tin nhắn hằng ngày', 'Tin nhắn hằng ngày'),
  ('Nghe chép A2 — Du lịch và chỉ đường', 'Du lịch và chỉ đường'),
  ('Nghe chép B1 — Cập nhật công việc', 'Cập nhật công việc'),
  ('Opinion B1 — Online Learning', 'Online Learning'),
  ('Opinion B1 — Public Transport', 'Public Transport'),
  ('Opinion B2 — Free Staff Lunches', 'Free Language Training'),
  ('Opinion B2 — Remote Work', 'Remote Work'),
  ('Opinion B2 — Training', 'Training'),
  ('Opinion C1 — AI in Hiring', 'AI in Hiring'),
  ('Opinion C1 — Environmental Responsibility', 'Environmental Responsibility'),
  ('Opinion C1 — Purpose of University', 'Purpose of University'),
  ('Opinion C1 — Remote Collaboration', 'Remote Collaboration'),
  ('Opinion C1 — Urban Development', 'Urban Development'),
  ('Pronunciation B1 — -ed Endings', '-ed Endings'),
  ('Pronunciation B1 — Final Consonants', 'Final Consonants'),
  ('Pronunciation B1 — Linking', 'Linking'),
  ('Pronunciation B1 — Numbers & Dates', 'Numbers & Dates'),
  ('Pronunciation B1 — Word Stress', 'Word Stress'),
  ('Question Response A2 — Favourite Meal', 'Favourite Meal'),
  ('Question Response A2 — Free Time', 'Free Time'),
  ('Question Response A2 — Transport', 'Transport'),
  ('Question Response A2 — Weekend', 'Weekend'),
  ('Question Response A2 — Where You Live', 'Where You Live'),
  ('Question Response B1 — Learning a Skill', 'Learning a Skill'),
  ('Question Response B1 — Meeting Preparation', 'Meeting Preparation'),
  ('Question Response B1 — Study Habit', 'Study Habit'),
  ('Question Response B2 — Adapting to Change', 'Adapting to Change'),
  ('Question Response B2 — Customer Service', 'Customer Service'),
  ('Read Aloud A1 — Daily Schedule', 'Daily Schedule'),
  ('Read Aloud A1 — Weather', 'Weather'),
  ('Read Aloud A2 — Appointment', 'Appointment'),
  ('Read Aloud A2 — Store Notice', 'Store Notice'),
  ('Read Aloud A2 — Travel', 'Travel'),
  ('Read Aloud B1 — Conference Center', 'Conference Center'),
  ('Read Aloud B1 — Delivery', 'Delivery'),
  ('Read Aloud B1 — Hotel Service', 'Hotel Service'),
  ('Read Aloud B1 — Office Announcement', 'Office Announcement'),
  ('Read Aloud B1 — Parking Notice', 'Parking Notice'),
  ('Read Aloud B2 — Customer Policy', 'Customer Policy'),
  ('Read Aloud B2 — Training', 'Training'),
  ('Reading A1 — Booking a City Tour', 'Booking a City Tour'),
  ('Reading A1 — Ordering Office Supplies', 'Ordering Office Supplies'),
  ('Reading A1 — Store Refund Policy', 'Store Refund Policy'),
  ('Reading A1–A2 — Everyday Texts', 'Everyday Texts'),
  ('Reading A2 — Borrowing Books from the University Library', 'Borrowing Books from the University Library'),
  ('Reading A2 — Notices & Messages', 'Notices & Messages'),
  ('Reading A2 — Setting Up a New Work Laptop', 'Setting Up a New Work Laptop'),
  ('Reading A2 — Shopping at the Supermarket', 'Shopping at the Supermarket'),
  ('Reading B1 — Finding the Right Camera', 'Finding the Right Camera'),
  ('Reading B1 — Practical English', 'Practical English'),
  ('Reading B1 — Welcoming a New Colleague', 'Welcoming a New Colleague'),
  ('Reading B1 — Workplace Documents', 'Workplace Documents'),
  ('Reading B2 — Dining Out: Ordering at a Restaurant', 'Dining Out: Ordering at a Restaurant'),
  ('Reading B2 — Joining a Study Group', 'Joining a Study Group'),
  ('Reading B2 — Workplace & Reports', 'Workplace & Reports'),
  ('Reading C1 — Analysis & Inference', 'Analysis & Inference'),
  ('Reading C1 — Navigating the Agile Stand-up', 'Navigating the Agile Stand-up'),
  ('Reading C1 — Navigating the Modern Medical Consultation', 'Navigating the Modern Medical Consultation'),
  ('Viết câu theo tranh: con người quanh ta (A2)', 'Viết câu theo tranh: con người quanh ta'),
  ('Viết câu theo tranh: đời sống và dịch vụ (A2)', 'Viết câu theo tranh: đời sống và dịch vụ'),
  ('Viết câu theo tranh: gia đình và thời gian rảnh (A2)', 'Viết câu theo tranh: gia đình và thời gian rảnh'),
  ('Viết câu theo tranh: mua sắm và đi lại (A2)', 'Viết câu theo tranh: mua sắm và đi lại'),
  ('Viết câu theo tranh: nơi làm việc (B1)', 'Viết câu theo tranh: nơi làm việc'),
  ('Viết câu theo tranh: sức khỏe và dịch vụ (B1)', 'Viết câu theo tranh: sức khỏe và dịch vụ'),
  ('Writing A1 — Booking a city tour', 'Booking a city tour'),
  ('Writing A1 — Borrowing books from the university library', 'Borrowing books from the university library'),
  ('Writing A1 — Shopping at the supermarket', 'Shopping at the supermarket'),
  ('Writing A2 — Dịch câu: Công việc (A2)', 'Dịch câu: Công việc'),
  ('Writing A2 — Dịch câu: Du lịch (A2)', 'Dịch câu: Du lịch'),
  ('Writing A2 — Helping a customer choose a product', 'Helping a customer choose a product'),
  ('Writing A2 — Messages & Simple Emails', 'Messages & Simple Emails'),
  ('Writing A2 — Sentence Builder', 'Sentence Builder'),
  ('Writing A2 — Setting up a new laptop at work', 'Setting up a new laptop at work'),
  ('Writing A2 — Welcoming a new colleague', 'Welcoming a new colleague'),
  ('Writing B1 — Joining a study group', 'Joining a study group'),
  ('Writing B1 — Ordering food at a restaurant', 'Ordering food at a restaurant'),
  ('Writing B1 — Professional Communication', 'Professional Communication'),
  ('Writing B1 — Professional Email', 'Professional Email'),
  ('Writing B2 — A software team stand-up meeting', 'A software team stand-up meeting'),
  ('Writing B2 — A visit to the doctor', 'A visit to the doctor'),
  ('Writing B2 — Problem & Solution Email', 'Problem & Solution Email'),
  ('Writing B2–C1 — Argument & Problem Solving', 'Argument & Problem Solving'),
  ('Writing C1 — Explaining a refund policy', 'Explaining a refund policy'),
  ('Writing C1 — Ordering office supplies', 'Ordering office supplies');

UPDATE "Quiz" t SET "title" = m."new" FROM "_title_map" m WHERE t."title" = m."old";
UPDATE "SpeakingExercise" t SET "title" = m."new" FROM "_title_map" m WHERE t."title" = m."old";
UPDATE "LearnerMistake" t SET "tag" = m."new" FROM "_title_map" m WHERE t."tag" = m."old";
UPDATE "LearnerMistake" t SET "detail" = jsonb_set(t."detail"::jsonb, '{title}', to_jsonb(m."new"))
FROM "_title_map" m WHERE t."detail"->>'title' = m."old";
-- An activity title is the exercise title, or "title — Câu 1/6".
UPDATE "LearningActivity" t SET "title" = m."new" || substr(t."title", length(m."old") + 1)
FROM "_title_map" m
WHERE t."title" = m."old" OR left(t."title", length(m."old") + 3) = m."old" || ' — ';

DROP TABLE "_title_map";

UPDATE "PracticeTopic" SET "name" = 'Reading Basic', "vietnameseName" = 'Đọc hiểu cơ bản'
WHERE "name" = 'Reading A1–A2';
UPDATE "PracticeTopic" SET "name" = 'Reading Intermediate', "vietnameseName" = 'Đọc hiểu trung cấp'
WHERE "name" = 'Reading B1–B2';
UPDATE "PracticeTopic" SET "name" = 'Reading Advanced', "vietnameseName" = 'Đọc hiểu nâng cao'
WHERE "name" = 'Reading C1';

-- The old level list in a listening quiz's metadata: the quiz's own level.
UPDATE "Quiz" SET "bilingualContent" = jsonb_set("bilingualContent"::jsonb, '{levels}', jsonb_build_array("practiceLevel"::text))
WHERE "practiceLevel" IS NOT NULL AND "bilingualContent"::jsonb->>'levels' ~ '"[ABC][12]"';
UPDATE "Quiz" SET "bilingualContent" = "bilingualContent"::jsonb - 'levelRange'
WHERE "bilingualContent"::jsonb ? 'levelRange';

-- 2. The writing lesson whose description said the opposite of its task.
UPDATE "Quiz" SET "description" = 'Bạn đang ở siêu thị và nhắn tin cho bạn của mình về những món đồ bạn đang mua.'
WHERE "description" = 'Bạn đang ở siêu thị và nhắn tin hỏi bạn có cần mua gì không.';

-- 3. Picture tasks of exam set 1 named after another picture.
UPDATE "Quiz" SET "title" = 'Viết câu theo tranh — Bếp nhà hàng'
WHERE "id" = 29 AND "title" = 'Viết câu theo tranh — Tủ tài liệu';
UPDATE "Quiz" SET "title" = 'Viết câu theo tranh — Quầy làm thủ tục sân bay'
WHERE "id" = 32 AND "title" = 'Viết câu theo tranh — Bảng giờ khởi hành';
UPDATE "Quiz" SET "title" = 'Viết câu theo tranh — Bí đỏ ở chợ'
WHERE "id" = 33 AND "title" = 'Viết câu theo tranh — Bãi để xe đạp';

-- 4. Eight leftover writing quizzes that open as "not found": archived, not
-- deleted, and only while nothing uses them.
UPDATE "Quiz" z SET "publicationStatus" = 'ARCHIVED'
WHERE z."id" BETWEEN 37 AND 44 AND z."publicationStatus" = 'PUBLISHED' AND z."practiceTopicId" IS NULL
  AND (z."title" LIKE 'Viết câu theo tranh — %' OR z."title" LIKE 'Thư phản hồi — %' OR z."title" LIKE 'Bài luận ý kiến — %')
  AND NOT EXISTS (SELECT 1 FROM "ToeicWritingSetItem" i WHERE i."writingQuizId" = z."id")
  AND NOT EXISTS (SELECT 1 FROM "Submission" s WHERE s."quizId" = z."id");

-- 5. Reading explanations written in English.
UPDATE "Question" SET "content" = jsonb_set("content"::jsonb, '{explanation}', to_jsonb('Thông báo nêu lý do đóng cửa là để bảo trì điện ("electrical maintenance").'::text))
WHERE "id" = 7 AND "content"::jsonb->>'explanation' = 'The notice gives electrical maintenance as the reason.';
UPDATE "Question" SET "content" = jsonb_set("content"::jsonb, '{explanation}', to_jsonb('Mai nói rõ sẽ gặp ở gần lối vào nhà ga ("near the station entrance").'::text))
WHERE "id" = 8 AND "content"::jsonb->>'explanation' = 'Mai explicitly says near the station entrance.';
UPDATE "Question" SET "content" = jsonb_set("content"::jsonb, '{explanation}', to_jsonb('Cuốn sổ thứ ba được tặng miễn phí khi mua hai cuốn.'::text))
WHERE "id" = 9 AND "content"::jsonb->>'explanation' = 'The third notebook is free when two are purchased.';
UPDATE "Question" SET "content" = jsonb_set("content"::jsonb, '{explanation}', to_jsonb('Tin nhắn yêu cầu bệnh nhân đến sớm 10 phút.'::text))
WHERE "id" = 10 AND "content"::jsonb->>'explanation' = 'The message asks the patient to arrive 10 minutes early.';
UPDATE "Question" SET "content" = jsonb_set("content"::jsonb, '{explanation}', to_jsonb('Hội viên cần xuất trình thẻ thành viên tại quầy lễ tân.'::text))
WHERE "id" = 11 AND "content"::jsonb->>'explanation' = 'A membership card is required at reception.';
UPDATE "Question" SET "content" = jsonb_set("content"::jsonb, '{explanation}', to_jsonb('Thông báo giải thích việc văn phòng đóng cửa vào thứ Bảy và cách nhân viên cần chuẩn bị trước.'::text))
WHERE "id" = 20 AND "content"::jsonb->>'explanation' = 'The message explains the Saturday closure and how employees can prepare.';
UPDATE "Question" SET "content" = jsonb_set("content"::jsonb, '{explanation}', to_jsonb('Quyền truy cập hệ thống từ xa vẫn được duy trì.'::text))
WHERE "id" = 21 AND "content"::jsonb->>'explanation' = 'Remote access remains available.';
UPDATE "Question" SET "content" = jsonb_set("content"::jsonb, '{explanation}', to_jsonb('Màu khách đặt đang tạm hết hàng nên công ty đưa ra các phương án giao hàng thay thế.'::text))
WHERE "id" = 22 AND "content"::jsonb->>'explanation' = 'The requested color is out of stock, so the company offers alternatives.';
UPDATE "Question" SET "content" = jsonb_set("content"::jsonb, '{explanation}', to_jsonb('Giờ mở cửa vào thứ Bảy là 9 giờ sáng.'::text))
WHERE "id" = 59 AND "content"::jsonb->>'explanation' = 'Saturday opening time is 9 A.M.';
UPDATE "Question" SET "content" = jsonb_set("content"::jsonb, '{explanation}', to_jsonb('Thông báo cho biết trung tâm đóng cửa vào Chủ nhật.'::text))
WHERE "id" = 60 AND "content"::jsonb->>'explanation' = 'The notice says it is closed on Sunday.';
UPDATE "Question" SET "content" = jsonb_set("content"::jsonb, '{explanation}', to_jsonb('Địa điểm họp thay đổi do thư viện đang tổ chức một sự kiện.'::text))
WHERE "id" = 61 AND "content"::jsonb->>'explanation' = 'The library event caused the move.';
UPDATE "Question" SET "content" = jsonb_set("content"::jsonb, '{explanation}', to_jsonb('Email cho biết giờ bắt đầu vẫn giữ nguyên như thường lệ là 4:30.'::text))
WHERE "id" = 62 AND "content"::jsonb->>'explanation' = 'The email says the usual time remains 4:30.';
UPDATE "Question" SET "content" = jsonb_set("content"::jsonb, '{explanation}', to_jsonb('Nhân viên phải dùng cổng thông tin nội bộ để đặt xe đạp.'::text))
WHERE "id" = 63 AND "content"::jsonb->>'explanation' = 'Employees must use the staff portal to reserve.';
UPDATE "Question" SET "content" = jsonb_set("content"::jsonb, '{explanation}', to_jsonb('Thông báo nội bộ nêu rõ có thể đặt trước tối đa ba ngày.'::text))
WHERE "id" = 64 AND "content"::jsonb->>'explanation' = 'The memo says up to three days.';
UPDATE "Question" SET "content" = jsonb_set("content"::jsonb, '{explanation}', to_jsonb('Câu cuối cùng nêu rõ mục đích của việc áp dụng hệ thống mới.'::text))
WHERE "id" = 65 AND "content"::jsonb->>'explanation' = 'The final sentence gives the purpose.';
UPDATE "Question" SET "content" = jsonb_set("content"::jsonb, '{explanation}', to_jsonb('Khách hàng thường xuyên phải xếp hàng chờ đợi.'::text))
WHERE "id" = 66 AND "content"::jsonb->>'explanation' = 'Customers often waited in line.';
UPDATE "Question" SET "content" = jsonb_set("content"::jsonb, '{explanation}', to_jsonb('Chủ tiệm cho biết thời gian chờ đợi đã giảm xuống.'::text))
WHERE "id" = 67 AND "content"::jsonb->>'explanation' = 'The owner reports that wait times fell.';
UPDATE "Question" SET "content" = jsonb_set("content"::jsonb, '{explanation}', to_jsonb('"Morning rush" chỉ khoảng thời gian đông khách vào buổi sáng.'::text))
WHERE "id" = 68 AND "content"::jsonb->>'explanation' = 'Morning rush refers to a busy time.';
UPDATE "Question" SET "content" = jsonb_set("content"::jsonb, '{explanation}', to_jsonb('Kết quả bước đầu khá khả quan, nhưng tỷ lệ tham gia vẫn còn thấp.'::text))
WHERE "id" = 69 AND "content"::jsonb->>'explanation' = 'Results are encouraging, but participation is low.';
UPDATE "Question" SET "content" = jsonb_set("content"::jsonb, '{explanation}', to_jsonb('Các quản lý nhận thấy số câu hỏi trong giai đoạn làm quen công việc giảm đi sau tháng thứ ba.'::text))
WHERE "id" = 70 AND "content"::jsonb->>'explanation' = 'Managers observed fewer onboarding questions after month three.';
UPDATE "Question" SET "content" = jsonb_set("content"::jsonb, '{explanation}', to_jsonb('Chỉ có 40% nhân viên tham gia nên cần cải thiện quy trình đăng ký và cách truyền đạt thông tin.'::text))
WHERE "id" = 71 AND "content"::jsonb->>'explanation' = 'Only 40% joined, so registration/communication should improve.';
UPDATE "Question" SET "content" = jsonb_set("content"::jsonb, '{explanation}', to_jsonb('Báo cáo xác định nhóm khách hàng quay lại dùng thanh toán di động là nguồn đóng góp lớn nhất.'::text))
WHERE "id" = 72 AND "content"::jsonb->>'explanation' = 'The report identifies returning mobile-checkout users as the largest source.';
UPDATE "Question" SET "content" = jsonb_set("content"::jsonb, '{explanation}', to_jsonb('Số lời phàn nàn đã giảm sau khi bổ sung thông tin thời gian giao hàng dự kiến.'::text))
WHERE "id" = 73 AND "content"::jsonb->>'explanation' = 'Complaints decreased after ETA information was added.';
UPDATE "Question" SET "content" = jsonb_set("content"::jsonb, '{explanation}', to_jsonb('Báo cáo cho biết tính năng thanh toán này sẽ được thử nghiệm thêm ở hai thị trường nữa.'::text))
WHERE "id" = 74 AND "content"::jsonb->>'explanation' = 'The report says the checkout will be tested in two more markets.';
UPDATE "Question" SET "content" = jsonb_set("content"::jsonb, '{explanation}', to_jsonb('Bài viết lập luận rằng các công cụ liên lạc cần có quy ước sử dụng chung để hiệu quả.'::text))
WHERE "id" = 75 AND "content"::jsonb->>'explanation' = 'The article argues that tools need shared communication norms.';
UPDATE "Question" SET "content" = jsonb_set("content"::jsonb, '{explanation}', to_jsonb('Bài viết đối lập điều được kỳ vọng (cải thiện) với thực tế (quá tải, bị gián đoạn).'::text))
WHERE "id" = 76 AND "content"::jsonb->>'explanation' = 'The contrast is between expected improvement and actual overload/interruption.';
UPDATE "Question" SET "content" = jsonb_set("content"::jsonb, '{explanation}', to_jsonb('Câu cuối cùng của bài đưa ra khuyến nghị này.'::text))
WHERE "id" = 77 AND "content"::jsonb->>'explanation' = 'The final sentence gives this recommendation.';
UPDATE "Question" SET "content" = jsonb_set("content"::jsonb, '{explanation}', to_jsonb('Bản ghi nhớ cho biết con số tổng hợp đã che lấp sự khác biệt giữa các nhóm.'::text))
WHERE "id" = 78 AND "content"::jsonb->>'explanation' = 'The memo says the aggregate figure hides team-level differences.';
UPDATE "Question" SET "content" = jsonb_set("content"::jsonb, '{explanation}', to_jsonb('Nhóm thiết kế sản phẩm đã hoàn thành nhiều công việc hơn một chút sau khi giảm bớt họp hành.'::text))
WHERE "id" = 79 AND "content"::jsonb->>'explanation' = 'Product design completed slightly more work after reducing meetings.';
UPDATE "Question" SET "content" = jsonb_set("content"::jsonb, '{explanation}', to_jsonb('Câu cuối liệt kê các tiêu chí đo lường bổ sung này.'::text))
WHERE "id" = 80 AND "content"::jsonb->>'explanation' = 'The final sentence lists these additional measures.';

-- 6. Stiff or half-translated Vietnamese.
UPDATE "Question" SET "content" = jsonb_set("content"::jsonb, '{explanation,vi}', to_jsonb('Thủ thư giải thích rằng học sinh có thể chọn gia hạn trực tuyến hoặc trực tiếp tại quầy thư viện nếu cần dùng lâu hơn.'::text))
WHERE "id" = 236 AND "content"::jsonb #>> '{explanation,vi}' = 'Thủ thư giải thích rằng học sinh có thể chọn gia hạn trực tuyến hoặc trực tiếp tại quầy lễ tân nếu cần dùng lâu hơn.';
UPDATE "Question" SET "content" = jsonb_set("content"::jsonb, '{explanation,vi}', to_jsonb('Clara bày tỏ rằng đây chính xác là áp lực nghiêm túc mà cô ấy đang cần lúc này.'::text))
WHERE "id" = 269 AND "content"::jsonb #>> '{explanation,vi}' = 'Clara bày tỏ rằng đây chính xác là sự thúc đẩy nghiêm ngặt mà cô ấy cần để cân bằng với công việc.';
UPDATE "Question" SET "content" = jsonb_set("content"::jsonb, '{explanation}', to_jsonb('Phần cuối văn bản gợi ý bệnh nhân hiện đại phải biết tự lên tiếng hiệu quả cho mình bằng cách sắp xếp các triệu chứng trước khi hẹn.'::text))
WHERE "id" = 333 AND "content"::jsonb #>> '{explanation}' = 'Phần cuối văn bản gợi ý bệnh nhân hiện đại phải đóng vai trò là người advocate hiệu quả bằng cách sắp xếp các triệu chứng trước khi hẹn.';

UPDATE "DictionaryEntry" SET "meaningVi" = 'thường, thường thì'
WHERE "headword" = 'usually' AND "meaningVi" = 'thường xuyên';

-- 7. An accepted answer the VPS copy of this sentence lacks.
UPDATE "Question" SET "content" = jsonb_set("content"::jsonb, '{acceptedAnswers}',
  ("content"::jsonb->'acceptedAnswers') || '["We are not allowed to use mobile phones in class."]'::jsonb)
WHERE "content"::jsonb->>'prompt' = 'Chúng tôi không được dùng điện thoại trong lớp.'
  AND NOT ("content"::jsonb->'acceptedAnswers') ? 'We are not allowed to use mobile phones in class.';
UPDATE "Question" SET "content" = jsonb_set("content"::jsonb, '{dismissedAnswers}', '[]'::jsonb)
WHERE "content"::jsonb->>'prompt' = 'Chúng tôi không được dùng điện thoại trong lớp.'
  AND NOT "content"::jsonb ? 'dismissedAnswers';
