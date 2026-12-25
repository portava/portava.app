package com.portava.media.upload
import org.junit.Assert.*
import org.junit.Test

class UploadWordsTest {
  @Test fun everyWordOfTheNoticeIsInTheLanguageOfTheApp() {
    fun notice(language: String) = UploadWords.of(listOf(language)).run { listOf(channel, title, transfers(3), cancel) }
    assertEquals(listOf("Media uploads", "Uploading media", "3 transfers in progress", "Cancel"), notice("en"))
    assertEquals(listOf("Tải ảnh và video lên", "Đang tải ảnh và video lên", "Đang có 3 lượt tải lên", "Hủy"), notice("vi"))
    assertEquals(listOf("رفع الوسائط", "جارٍ رفع الوسائط", "3 عمليات رفع جارية", "إلغاء"), notice("ar"))
    assertEquals(listOf("사진과 동영상 업로드", "사진과 동영상 올리는 중", "3건 올리는 중", "취소"), notice("ko"))
    assertEquals(listOf("上传照片和视频", "正在上传照片和视频", "正在进行 3 项上传", "取消"), notice("zh"))
  }
  @Test fun theNumberOfTransfersPicksThePluralFormOfTheLanguage() {
    fun texts(words: UploadWords, vararg counts: Int) = counts.map { words.transfers(it) }
    assertEquals(listOf("0 transfers in progress", "1 transfer in progress", "2 transfers in progress"), texts(UploadWords.EN, 0, 1, 2))
    assertEquals(listOf("Đang có 1 lượt tải lên", "Đang có 2 lượt tải lên"), texts(UploadWords.VI, 1, 2))
    // zero, one, two; then few (3 to 10), many (11 to 99) and other (the hundreds), also above a hundred.
    assertEquals(listOf("لا توجد عمليات رفع جارية", "عملية رفع واحدة جارية", "عمليتا رفع جاريتان"), texts(UploadWords.AR, 0, 1, 2))
    listOf(3, 10, 103, 110).forEach { assertEquals("$it عمليات رفع جارية", UploadWords.AR.transfers(it)) }
    listOf(11, 32, 99, 100, 101, 102, 111).forEach { assertEquals("$it عملية رفع جارية", UploadWords.AR.transfers(it)) }
  }
  @Test fun aPhoneIsAskedForItsLanguagesInTheirOrder() {
    assertEquals(UploadWords.VI, UploadWords.of(listOf("fr-FR", "vi-VN", "ar-EG")))
    assertEquals(UploadWords.AR, UploadWords.of(listOf("ar_EG", "en-US")))
    assertEquals(UploadWords.EN, UploadWords.of(listOf("fr-FR", "", "video")))
    assertEquals(UploadWords.EN, UploadWords.of(emptyList()))
  }
  @Test fun chineseIsSimplifiedAndTraditionalIsAnotherLanguage() {
    listOf("zh", "zh-CN", "zh-Hans-CN", "zh-SG", "zh_Hans_HK").forEach { assertEquals(it, UploadWords.ZH, UploadWords.of(listOf(it, "vi-VN"))) }
    listOf("zh-Hant-TW", "zh-TW", "zh-HK", "zh_MO", "zh-Hant").forEach { assertEquals(it, UploadWords.VI, UploadWords.of(listOf(it, "vi-VN"))) }
    assertEquals(UploadWords.KO, UploadWords.of(listOf("ko-KR", "en-US")))
  }
}
