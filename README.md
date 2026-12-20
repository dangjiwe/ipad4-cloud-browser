# iPad 4 Cloud Chrome Hybrid (`iOS 8.4.1`)

Biến chiếc **iPad 4 (iOS 8.4.1)** thành thiết bị lướt mượt mà các website hiện đại như **Gemini, YouTube (phát Video HD 720p gốc bằng phần cứng), Facebook, TikTok** và duyệt web tự do y như trên Windows 10 — **hoạt động hoàn toàn độc lập ngay cả khi đã tắt máy tính Windows (0đ/tháng, không cần thẻ Visa/Mastercard)**.

---

## Tính năng nổi bật

1. **Chạy độc lập 100% khi tắt PC Windows:** Đặt nhân trình duyệt Chromium thật trên máy chủ **GitHub Codespaces miễn phí (2 nhân CPU, 8GB RAM, 15GB ổ cứng lưu sẵn tài khoản đăng nhập)** kết hợp trang khởi chạy toàn màn hình 24/7 trên **GitHub Pages**.
2. **Đánh thức & Tắt nghỉ từ xa ngay trên iPad 4:** Mở biểu tượng trên iPad là tự đánh thức máy chủ; xem xong bấm nút **`[Nghỉ]`** trên thanh công cụ (hoặc để không 20 phút tự nghỉ) giúp 60 giờ miễn phí mỗi tháng dùng được cực kỳ lâu.
3. **Nút `[Video HD]` phát phần cứng mượt 30–60fps:** Tách luồng video YouTube / TikTok / Facebook (kèm sẵn cookie tài khoản bạn đang đăng nhập) thành luồng **H.264 MP4 / HLS 720p** truyền thẳng vào trình phát phần cứng của chip Apple A6X trên iPad 4.
4. **Chuẩn 100% cho Safari iOS 8.4.1:**
   - Kèm bộ cài cấu hình chứng chỉ gốc hiện đại (`.mobileconfig`) 1 chạm qua Wi-Fi nội bộ để mở khóa toàn bộ HTTPS/TLS 1.2 trên iOS 8.
   - Toàn bộ mã giao diện phía iPad kiểm định chặt bằng AST chuẩn **ECMAScript 5 (ES5)** và chỉ dùng 1 đối tượng `Image` tái sử dụng để không bao giờ tràn 1GB RAM của iPad 4.
   - Có thanh gõ **Tiếng Việt (Telex/VNI gốc iPad)**, cảm ứng chạm, nhấn giữ chuột phải, vuốt cuộn mượt, xoay ngang/dọc tự động, và tự chuyển sang chế độ HTTP dự phòng nếu mạng chặn WebSocket.

---

## Hướng dẫn Cài đặt (Chỉ cần dùng máy tính Windows 1 lần đầu)

1. Nhấp đúp chạy file **`setup-windows.bat`** trên máy tính Windows (cửa sổ trình duyệt sẽ tự mở `http://localhost:3000/setup`).
2. **Làm theo 3 bước tiếng Việt trên màn hình:**
   - **Bước 1:** Mở Safari trên iPad 4 (cùng mạng Wi-Fi), nhập đường dẫn ngắn hiện trên màn hình (`http://192.168.x.x:3000/certs.mobileconfig`) và bấm **Cài đặt (Install)** để cập nhật chứng chỉ HTTPS mới cho iOS 8.4.1.
   - **Bước 2:** Tạo mã GitHub Token miễn phí (tích quyền `repo` và `codespace`), đặt mật khẩu bảo vệ cá nhân của bạn (tối thiểu 8 ký tự), rồi bấm **Tự động Cài đặt & Khởi chạy lên Cloud**.
   - **Bước 3:** Mở đường dẫn `https://<tên-bạn>.github.io/ipad4-cloud-browser/` trên Safari iPad 4, bấm **Chia sẻ (Share) -> Thêm vào MH chính (Add to Home Screen)**.
3. **Xong!** Bạn có thể tắt hẳn máy tính Windows và dùng chiếc iPad 4 độc lập ở bất cứ đâu có Wi-Fi.

---

## Chế độ Phụ: Chạy trực tiếp ngay trên PC Windows (Độ trễ 0ms qua Wi-Fi nhà)

Nếu lúc nào bạn đang bật sẵn máy tính Windows và không muốn tiêu tốn quỹ 60 giờ Cloud miễn phí, bạn chỉ cần nhấp đúp **`start-local-windows.bat`** rồi mở `http://<IP-Máy-Tính>:3000` trên iPad 4.

---

## Kiểm thử tự động

```bash
npm test
```
