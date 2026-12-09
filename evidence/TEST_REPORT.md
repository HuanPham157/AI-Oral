# Báo cáo kiểm thử hệ thống AIOralCheck

## 1. Kết quả tổng hợp lần chạy

Lần chạy ngày 2026-12-09 trên máy phát triển Windows, Chromium headless và Python virtualenv của từng dịch vụ:

| Nhóm | Mô tả | Pass | Fail | Skip |
|---|---|---:|---:|---:|
| Playwright E2E | Luồng giao diện, API local và các luồng lớp/bài tập; loại các test ghi DB thật | 33 | 0 | 0 |
| Python tests - `cheating-api` | Chấm rubric, alignment, đánh giá phát âm với HTTP Azure được giả lập trong test | 9 | 0 | 0 |
| Python tests - AI grader | Engine chấm điểm dùng model embedding Sentence Transformers thật và tập fixture tổng hợp | 64 | 0 | 0 |
| **Tổng** | **Ba bộ test đã thực thi** | **106** | **0** | **0** |

- Tỷ lệ Pass trên số test đã thực thi: **100% (106/106)**.
- Trong 33 Playwright test Pass, hai test API gửi tổng cộng **25 HTTP request không có token** tới API local; cả 25 phản hồi đúng `401 Unauthorized`.
- Hai test CRUD yêu cầu Supabase và tài khoản test, cùng test tham gia lớp có ghi membership không cleanup, được loại khỏi lần chạy mặc định; chúng không bị tính là Pass hoặc Skip.
- Script được chạy lại thành công: **6/6 suite Pass**, tổng cộng 106 test case Pass, 0 Fail, 0 Skip. Chi tiết ở [`latest-test-run.txt`](./latest-test-run.txt).
- Kiểm thử tích hợp có ghi/đọc dữ liệu trên Supabase thật: **chưa thực hiện**. Vì vậy không kết luận database production/staging hoạt động từ các kết quả này.
- Coverage theo dòng/nhánh: **Chưa đo**; hiện chưa cấu hình công cụ thu coverage.
- Bug được phát hiện và sửa trong đợt chạy: **0**. Đây là kết quả kiểm thử, không phải xác nhận các ca UAT/staging.

## 2. Chi tiết và mức độ “thật” của test

### Playwright E2E (33 Pass)

Playwright chạy trình duyệt Chromium thật và ứng dụng local, kiểm tra UI, điều hướng, validation, phản hồi lỗi, các tương tác lớp/bài tập/quản trị và một số API. Một số test cố ý mock Auth/API để kiểm soát dữ liệu và kiểm thử tình huống lặp lại được; các test này là E2E UI với backend HTTP giả lập, **không** chứng minh Supabase thật đã xác thực hay lưu DB.

Các kiểm tra API thiếu token gửi request tới API local đang chạy và xác nhận `401`. Test CRUD Supabase thật không nằm trong lần chạy mặc định.

### Python tests `cheating-api` (9 Pass)

Chạy test thực tế của dịch vụ: tính điểm rubric, căn chỉnh transcript, và route nhận transcript đã chỉnh sửa. Test phát âm thay HTTP request tới Azure bằng phản hồi fixture để kiểm tra chuyển đổi audio/điểm an toàn; đây **không phải** lần gọi Azure Speech trực tiếp.

### Python tests AI grader (64 Pass)

Chạy engine chấm bài cục bộ với model Sentence Transformers thật trong môi trường test và fixture câu trả lời tổng hợp. Đây không phải đánh giá trên tập điểm giảng viên thật; README cấu hình engine cũng lưu ý cần hiệu chỉnh lại với dữ liệu review thực tế.

## 3. Lệnh chạy lại trên Windows PowerShell

Chạy toàn bộ các bộ test an toàn và quality checks bằng một script (không in hoặc lưu nội dung `.env.local`, không tự chạy test Supabase có ghi DB):

```powershell
.\evidence\run-tests.ps1
```

Tóm tắt lần chạy gần nhất được tạo tại [`latest-test-run.txt`](./latest-test-run.txt). Script không lưu log thô để tránh đưa dữ liệu nhạy cảm vào evidence.

Chỉ bật CRUD test với Supabase khi dùng project và tài khoản kiểm thử riêng; test sẽ tạo rồi xóa dữ liệu test:

```powershell
.\evidence\run-tests.ps1 -IncludeSupabaseCrud -ConfirmDatabaseWrites
```

Không bật test tham gia lớp trong script tổng hợp: bài test hiện tại tạo membership trên Supabase nhưng không tự cleanup.

Các lệnh riêng nếu muốn chạy từng suite:

Chạy E2E an toàn đã dùng cho báo cáo (loại ca có ghi membership vào Supabase):

```powershell
npx playwright test --project=chromium --reporter=list --grep-invert "API tham gia lớp"
```

Chỉ chạy ba ca đăng nhập:

```powershell
npx playwright test tests/auth-routing.spec.ts --project=chromium --grep "TC-0" --reporter=list
```

Chạy unit/service tests `cheating-api`:

```powershell
Push-Location .\cheating-api
.\.venv\Scripts\python.exe -m pytest -q
Pop-Location
```

Chạy unit/service tests của AI grader:

```powershell
Push-Location .\backend\src\ai-service
.\.venv\Scripts\python.exe -m pytest -q tests
Pop-Location
```

Chạy CRUD E2E với Supabase thật chỉ khi đã chuẩn bị tài khoản test riêng và cấu hình các biến `TEST_EMAIL_B`, `TEST_PASSWORD_B` cùng Supabase trong `.env.local`:

```powershell
npx playwright test tests/tasks.spec.ts --project=chromium --grep "đã xác thực|Supabase thật"
```

Kiểm thử tham gia lớp `tests/class-join.spec.ts` có thể tạo membership thử trong database và không tự cleanup; chỉ chạy trên project/lớp/test account riêng sau khi xác nhận trạng thái dữ liệu và đã chuẩn bị cách dọn dữ liệu. Không dùng tài khoản hoặc lớp production để kiểm thử.

## 4. Log và xác nhận chất lượng

- Tóm tắt lần chạy script mới nhất: [`latest-test-run.txt`](./latest-test-run.txt).
- Log một lần chạy Playwright trước đó: [`playwright-full-suite-run.txt`](./playwright-full-suite-run.txt).
- Lần chạy riêng TC-01 đến TC-03: [`playwright-login-run.txt`](./playwright-login-run.txt).
- `npx eslint .`: Pass, 0 lỗi và 64 cảnh báo lint hiện có.
- `npx tsc --noEmit`: Pass.
- `npm run build`: Pass.

## 5. Hướng dẫn demo trình duyệt

Để trình bày E2E trên giao diện:

1. Từ thư mục gốc chạy lệnh Playwright E2E ở mục 3. Playwright tự khởi động ứng dụng local qua `webServer`.
2. Quan sát báo cáo terminal: các case giao diện đăng ký, dashboard, lớp, bài tập, phân quyền API đều có kết quả từng test; lần chạy script gần nhất kết thúc với `106 passed`, `0 failed`, `0 skipped` trên các test đã chọn.
3. Với đăng nhập sai/đúng và form rỗng, mở `http://localhost:3000/login`; các test TC-01/02 hiện dùng Auth mock. Không trình bày chúng như đăng nhập Supabase thật.
4. Muốn demo ghi/đọc dữ liệu Supabase thật, chuẩn bị tài khoản test chuyên dụng, đảm bảo biến môi trường đã cấu hình và chạy CRUD E2E riêng. Không dùng thông tin đăng nhập thật trong slide hoặc log chia sẻ.
