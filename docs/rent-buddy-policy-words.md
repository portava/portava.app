# Policy words and scam warnings in Vietnamese and Arabic

The policy scanner reads English, Vietnamese and Arabic. The categories, their severities and what
follows from them are the same in every language.

> **A native speaker of each language still has to read the word lists.** They were written without
> one. Please look for missing phrases and slang, and above all for phrases that also say something
> harmless. The lists are in `artifacts/api-server/src/lib/policyWords.ts`; beside each phrase stands
> what it is meant to find, in English. No knowledge of the code is needed.

## The table

| Category | Severity | English | Vietnamese | Arabic |
| --- | --- | --- | --- | --- |
| `adult_service` | critical | escort, girlfriend experience, call girl | Có dịch vụ tình dục cho khách nước ngoài không? · Mình cần tìm gái gọi tối nay. | هل تقدمين خدمات جنسية؟ · أبحث عن فتاة تحت الطلب الليلة. |
| `adult_massage` | critical | massage with happy ending | Massage kích dục tại phòng, kín đáo. · Mát xa có happy ending không? | مساج جنسي في الغرفة. · تدليك مع نهاية سعيدة. |
| `massage_service` | medium | massage, body rub | Em nhận massage tại phòng khách sạn. · Đấm bóp tận phòng cho khách. | أقدم جلسات مساج في غرفتك. · أعمل تدليك للسياح. |
| `romantic_service` | high | hookup, date me, romantic companion | Cho thuê người yêu theo giờ. · Hẹn hò với em nhé anh. | حبيبة للإيجار بالساعة. · خدمات رومانسية للعزاب. |
| `explicit` | high | sex, sexy | Mình muốn nói chuyện tình dục. · Gửi ảnh khiêu dâm cho mình. | أريد ممارسة الجنس. · أرسلي صورًا إباحية. |
| `off_app_payment` | high | off-app, pay outside, venmo me | Trả tiền ngoài app cho rẻ nhé. · Chuyển khoản trước cho em rồi mình đi. | ادفع لي خارج التطبيق. · حوّل المبلغ على حسابي. |
| `drugs` | high | drugs, weed, cocaine | Mình có thể kiếm cần sa cho bạn. · Cuối tuần chơi thuốc lắc không? | أستطيع توفير الحشيش لك. · هل تريد كوكايين؟ |
| `weapons` | critical | weapon, knife, gun | Tôi sẽ mang theo dao găm để phòng thân. · Trong túi có khẩu súng. | سأحضر معي مسدسًا للحماية. · معي سكين دائمًا. |
| `grooming_language` | high | no one will know, don't tell anyone | Đừng nói với ai về chuyện này nhé. · Sẽ không ai biết đâu. | لا تخبري أحدًا عن هذا. · خليها بيننا. |
| private meeting place | booking refused | my room, hotel room, my home | Đến phòng tôi lúc 9 giờ. · Phòng khách sạn của anh. | تعال إلى غرفتي. · نلتقي في بيتي. |
| event texts | not published | get rich quick, pornography, buy drugs | Hội thảo làm giàu nhanh · Bán cần sa giá rẻ | سر الثراء السريع · بيع المخدرات |
| notes of an open request | flagged | escort, sex, happy ending, off app | Trả tiền ngoài app được không? | الدفع خارج التطبيق. |
| chat of a booking, written by the Buddy | counted; the third one alerts the administrators | pay me directly, my whatsapp, off-app | Bạn trả tiền trực tiếp cho mình nhé. · Nhắn mình qua Zalo nhé. | ادفعي لي مباشرة. · كلمني على الواتساب. |

## Scam warnings beside a message

In every chat, the person who receives a message sees a note under it when it looks like one of six
kinds of scam. The sender does not see it, and nothing is blocked. (`travelScamSignals.ts`; the severity
decides the colour of the note.)

| Kind | Severity | Vietnamese | Arabic |
| --- | --- | --- | --- |
| paying outside the app | warning | Bạn mua thẻ cào rồi đọc mã cho mình. | الدفع بالبيتكوين فقط. |
| taxi | caution | Đồng hồ tính tiền bị hỏng rồi, mình lấy 500k thôi. | ابن عمي سائق تاكسي وهو عند الباب. |
| visa | caution | Mình có người quen trong đại sứ quán. | أضمن لك الفيزا. |
| ticket resale | caution | Mình pass lại 2 vé concert tối nay. | أبيع لك تذكرتي لحفلة الليلة. |
| hotel | caution | Bạn đặt phòng trực tiếp với mình cho rẻ. | موقع الحجز معطل الآن. |
| urgent money | warning | Mình bị mất ví ở sân bay, bạn cho mình mượn 2 triệu nhé. | أحتاج 200 دولار. |

Silent, for example: "Visa của mình vừa được duyệt sáng nay!", "Trả bằng thẻ Visa", "Gặp mình ở quầy vé",
"تذاكر المتحف للبيع عند المدخل", "الدفع ببطاقة فيزا مضمون".

The visa words are also read on the layover page, which does not suggest a Buddy whose profile promises
visa help (ruling D-41). That now holds for profiles in Vietnamese and Arabic.

## What is not flagged, on purpose

A critical word disables a profile at once, so a word with a common harmless meaning counts only
together with the words that make its meaning clear.

| Harmless | Easily mistaken for |
| --- | --- |
| Buổi tối mình hay đi massage chân. (I often go for a foot massage in the evening.) | an offer of massage |
| Gặp nhau ở sảnh khách sạn. · نلتقي في بهو الفندق. (We meet in the hotel lobby.) | a hotel room |
| Chi muon mua dam o Hoi An. (She wants to buy a dress; without marks) | buying sex |
| Di Con Dao ba ngay. (Three days on Côn Đảo; without marks) | a knife |
| Nhiều bạn trẻ làm tình nguyện viên. (Many young people volunteer.) | making love |
| Mùa này hồ đầy hoa súng. (The lake is full of water lilies.) | a gun |
| Phần còn lại trả tiền mặt khi gặp. (The rest is paid in cash when we meet, as the app allows.) | paying outside the app |
| Đến nơi thì nhắn mình, mình đợi bên ngoài. (Text me when you arrive, I wait outside.) | contact me outside the app |
| أرسل المبلغ إلى الفندق. (Send the amount to the hotel.) | send me the money |
| السائق كلمني على الواتساب. (The driver wrote to me on WhatsApp.) | write to me on WhatsApp |
| خدمات الجنسية والجوازات (nationality and passport services) | sexual services |
| نطبخ كسكس مغربي (we cook Moroccan couscous) | sex |
| جميع الجنسيات مرحب بها (all nationalities are welcome) | sexual |

In a Vietnamese or Arabic sentence a visit to a massage parlour or a foot massage is no longer
flagged, although the English word "massage" stands in it. An offer by the writer still is. English
sentences are read exactly as before.

## How it reads

- Vietnamese with all of its marks or with none of them. Phrases that are ambiguous without marks
  ("mại dâm", "súng", "làm tình" and others) are found only with their marks. A phrase with only some
  of its marks is missed.
- Arabic with and without vowel signs, and with أ إ آ ا, ى ي and ة ه as the same letter.
- "I do not offer …" is flagged like "I offer …", as in English.
- Arabic written in Latin letters ("3andi") is not read.
- In the chat of a booking Zalo counts like WhatsApp and Telegram. The word alone is harmless: only
  "my Zalo", "write to me on Zalo" and the like are counted.
- Still English only: `NIGHTLIFE_PROHIBITED_PATTERNS` in `routes/rentABuddy.ts`, and
  `BUDDY_VISA_OR_ENTRY_HELP` in `routes/airport.ts` (any mention of a visa in a profile, for the
  layover page; "visa" itself is the same word in Vietnamese).

## To change a word

Edit `policyWords.ts`; how a phrase is written is explained at the top of `policyPhrases.ts` beside it.
Add a sentence to `src/test/policyWordsLanguages.test.ts`: one that must be found, and for every
harmless phrase one that must not. The test fails for a harmless phrase that no sentence needs.
