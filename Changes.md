# Change Log

Ghi nhận các thay đổi và kết quả xử lý trong phiên làm việc đến ngày 01/12/2026.

## Luồng vấn đáp và bài tập

- Mở rộng trang làm bài của học sinh để tải đề/câu hỏi từ Backend, bắt đầu hoặc làm lại lượt trả lời, ghi âm hoặc tải tệp audio, theo dõi trạng thái nhận dạng, chỉnh sửa transcript, nộp câu trả lời và xem điểm AI đề xuất.
- Bổ sung xử lý khôi phục trạng thái transcript khi tải lại trang, tránh ghi đè transcript cũ khi ghi âm lại và hiển thị lỗi/thời gian chờ rõ hơn.
- Cập nhật trình tạo câu hỏi của giáo viên để nội dung `.txt` được đưa vào đề và đáp án tham khảo.
- Thêm proxy Next.js `/backend-api` tới NestJS API; các yêu cầu được gắn thông tin xác thực phiên đăng nhập. Cập nhật thông báo lỗi để chỉ ra lỗi Backend/proxy thay vì chỉ báo yêu cầu không thành công.
- Giữ rõ phạm vi chưa có: giám sát webcam và trang giảng viên tổng hợp/duyệt điểm chưa được tích hợp.

## Đồng bộ cấu hình

- Chuẩn hóa cấu hình local về `.env.local` tại thư mục gốc cho Next.js, NestJS API, worker và AI service.
- NestJS API/worker nạp tệp gốc; backend dùng `NEXT_PUBLIC_SUPABASE_URL` và `NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY`, rồi ánh xạ sang tên nội bộ khi sử dụng.
- Yêu cầu `DATABASE_URL` trong cùng tệp gốc cho hàng đợi `pg-boss`. `SUPABASE_SECRET_KEY` và `AI_SERVICE_TOKEN` là biến chỉ dùng phía server; AI service dùng cùng `AI_SERVICE_TOKEN` với backend.
- Cập nhật hướng dẫn chạy AI service bằng Uvicorn với `--env-file ..\..\..\.env.local`, cùng hướng dẫn backend, worker và triển khai.
- `backend/.env.example` và `backend/src/ai-service/.env.example` là ghi chú tham chiếu, không phải nguồn cấu hình riêng.
- `sourceAddon/` là cây tham khảo độc lập, không được ứng dụng hiện tại nạp. Mã trong `shared/` được kiểm tra không đọc biến môi trường.
- Cập nhật thông báo thiếu token và lỗi hàng đợi để nhắc đúng tệp cấu hình gốc.

## Mẫu cấu hình và bảo vệ thông tin nhạy cảm

- Chuẩn hóa `.env.example` để dùng tên Supabase `NEXT_PUBLIC_*`; các giá trị bí mật, mật khẩu thử nghiệm và `DATABASE_URL` trong mẫu phải để trống.
- Phát hiện mẫu `.env.example` có giá trị nhạy cảm và dòng `AI_SERVICE_TOKEN` trùng lặp; đã xóa giá trị khỏi mẫu, chuẩn hóa tên biến Supabase và chỉ giữ một dòng cho mỗi khóa.
- Không đọc nội dung `.env.local` trong quá trình rà soát và không ghi giá trị bí mật vào tài liệu này.
- Một số khóa/chuỗi kết nối đã được gửi trong nội dung hội thoại. Cần thu hồi hoặc thay mới các khóa/token và mật khẩu cơ sở dữ liệu có thể đã bị lộ; sau đó chỉ lưu giá trị mới trong `.env.local`, không gửi lại qua chat hoặc commit.

## Lỗi Backend API và trạng thái xác minh

- Lỗi khởi động ban đầu được xác định là thiếu `DATABASE_URL`; backend kiểm tra biến này và dừng nếu chưa cấu hình.
- Backend sau đó khởi động thành công; log ghi API tại `http://localhost:4000/api`, và health check `GET /api/health` từng trả HTTP 200.
- Khi học sinh mở đề, Next.js báo proxy HTTP 500. Log proxy cho thấy `ECONNREFUSED` tới cả `::1:4000` và `127.0.0.1:4000`; kiểm tra sau đó xác nhận cổng 4000 không còn tiến trình lắng nghe, trong khi frontend ở cổng 3000 vẫn chạy.
- Vì vậy lỗi hiện tại là Backend không chạy/không còn nghe tại `localhost:4000`, không phải bằng chứng `BACKEND_URL` sai. Chạy `npm --prefix backend run start:dev`, giữ terminal hoạt động, rồi xác nhận `http://localhost:4000/api/health` trả HTTP 200 trước khi thử mở đề lại.
- Việc tải trang `/student/assignments/[id]` với HTTP 200 chỉ xác nhận Next.js hiển thị được trang; chưa xác nhận API đã tải dữ liệu đề thành công.
- Worker và AI service cần cho xử lý/chấm bài; riêng việc tải đề cần Backend API hoạt động và cấu hình Supabase hợp lệ.

## Tài liệu và kiểm tra

- Cập nhật `README.md` và `backend/src/ai-service/README.md` về cấu hình dùng chung, cách khởi động các service và các phần còn ngoài phạm vi.
- Thêm `sourceAddon/` vào exclusions của cấu hình TypeScript/ESLint để mã tham khảo không bị kiểm tra như ứng dụng đang chạy.
- Các kiểm tra đã chạy sau thay đổi cấu hình: `npx eslint .` (0 lỗi, 66 cảnh báo), `npx tsc --noEmit`, `npm run build`, `npm --prefix backend run typecheck`, `npm --prefix backend run build`; tất cả hoàn tất thành công.
- Đã kiểm tra ánh xạ biến Supabase backend bằng giá trị giả; không kiểm tra kết nối thật tới Supabase hoặc hoàn tất luồng đề sau khi Backend dừng.

## Hướng dẫn chạy local

1. Điền các biến cần thiết trong `.env.local` ở thư mục gốc; không dùng `backend/.env`.
2. Chạy NestJS API bằng `npm --prefix backend run start:dev` và giữ terminal mở.
3. Xác nhận `http://localhost:4000/api/health` trả HTTP 200.
4. Chạy frontend bằng `npm run dev`, đăng nhập và thử mở đề bài.
5. Để dùng luồng ghi âm/chấm điểm, chạy thêm worker và AI service theo hướng dẫn trong `README.md`.
