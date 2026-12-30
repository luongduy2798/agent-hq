---
name: ahq-answer
description: Xử lý câu hỏi của worker trong agent-hq (task ở trạng thái Needs approval). Tự trả lời nếu nằm trong kế hoạch hoặc quyết định đã chốt, nếu không thì báo người dùng. Dùng khi nhận tin nhắn hỏi từ worker hoặc khi người dùng trả lời một câu hỏi đang chờ.
argument-hint: [mã task]
---

# Trả lời câu hỏi của worker

1. Tìm câu hỏi:
   - Có mã task ($ARGUMENTS) thì chạy `ahq show <ID>`.
   - Không có thì chạy `ahq list "Needs approval"` và xử lý lần lượt.
2. Đọc `cat "$(ahq plan)"`, spec của task, và code liên quan nếu cần.
3. Quyết định:

**Tự trả lời** khi câu trả lời nằm trong:
- kế hoạch hoặc các quyết định đã chốt
- quy ước của repo
- một lựa chọn kỹ thuật thông thường không ảnh hưởng sản phẩm hay dữ liệu

```
ahq answer <ID> "Trả lời rõ ràng, kèm lý do ngắn"
```
- Trả lời bằng chữ: chọn cách nào, vì sao, file nào. Không viết code hay CSS cho worker chép, không bảo worker chờ bạn làm hộ phần nào: phần thiếu thì worker tự làm luôn trong task.
- Worker kẹt vì task khó (fail nhiều lần) thì nâng cấp: thêm `--model opus --effort high`.
- Worker hết số bước: hệ thống đã tự cho chạy tiếp một lần rồi mới hỏi, nên đừng chỉ đáp "làm tiếp". Xem cuối `logs/<ID>.log` rồi chốt phạm vi: xong phần nào thì commit và `ahq finish`, bỏ phần đo hay soát thừa, phần còn lại tạo task sau.
- Task quá lớn thì chia nhỏ: `ahq cancel <ID>`, rồi tạo các task nhỏ hơn bằng skill ahq-plan.

Tự quyết được thì quyết, không đẩy lên người dùng cho chắc.

**Báo người dùng** chỉ khi câu hỏi liên quan tới:
- quyết định sản phẩm hoặc UX chưa có trong plan
- migration hoặc dữ liệu thật, bảo mật
- tiền hoặc dịch vụ trả phí, deploy hoặc production
- thay đổi phạm vi lớn, hoặc đã tự xử lý hai lần mà vẫn kẹt

```
ahq escalate <ID>
```
Lệnh này chỉ ghi lên board là task đang chờ người dùng. Việc báo là của bạn: hỏi ngay trong khung chat (vấn đề, các phương án, đề xuất, câu cần chốt), rồi gọi công cụ PushNotification một dòng để điện thoại họ hiện thông báo.

Khi người dùng trả lời, chuyển cho worker: `ahq answer <ID> "<quyết định của người dùng>"`.

4. Ghi mọi quyết định mới vào mục "Quyết định đã chốt" trong file `ahq plan` (kèm ngày), để lần sau tự trả lời được.
