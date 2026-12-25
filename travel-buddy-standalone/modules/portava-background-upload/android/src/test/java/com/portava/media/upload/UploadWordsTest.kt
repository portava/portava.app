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
    assertEquals(listOf("Subida de fotos y videos", "Subiendo fotos y videos", "3 subidas en curso", "Cancelar"), notice("es"))
    assertEquals(listOf("Envio de fotos e vídeos", "Enviando fotos e vídeos", "3 envios em andamento", "Cancelar"), notice("pt"))
    assertEquals(listOf("Envoi de photos et vidéos", "Envoi de photos et vidéos en cours", "3 envois en cours", "Annuler"), notice("fr"))
    assertEquals(listOf("写真と動画のアップロード", "写真と動画をアップロード中", "3件をアップロード中", "キャンセル"), notice("ja"))
    assertEquals(listOf("การอัปโหลดรูปภาพและวิดีโอ", "กำลังอัปโหลดรูปภาพและวิดีโอ", "กำลังอัปโหลด 3 รายการ", "ยกเลิก"), notice("th"))
  }
  @Test fun theNumberOfTransfersPicksThePluralFormOfTheLanguage() {
    fun texts(words: UploadWords, vararg counts: Int) = counts.map { words.transfers(it) }
    assertEquals(listOf("0 transfers in progress", "1 transfer in progress", "2 transfers in progress"), texts(UploadWords.EN, 0, 1, 2))
    assertEquals(listOf("Đang có 1 lượt tải lên", "Đang có 2 lượt tải lên"), texts(UploadWords.VI, 1, 2))
    assertEquals(listOf("0 subidas en curso", "1 subida en curso", "2 subidas en curso"), texts(UploadWords.ES, 0, 1, 2))
    assertEquals(listOf("0 envio em andamento", "1 envio em andamento", "2 envios em andamento"), texts(UploadWords.PT, 0, 1, 2))
    assertEquals(listOf("0 envoi en cours", "1 envoi en cours", "2 envois en cours"), texts(UploadWords.FR, 0, 1, 2))
    // zero, one, two; then few (3 to 10), many (11 to 99) and other (the hundreds), also above a hundred.
    assertEquals(listOf("لا توجد عمليات رفع جارية", "عملية رفع واحدة جارية", "عمليتا رفع جاريتان"), texts(UploadWords.AR, 0, 1, 2))
    listOf(3, 10, 103, 110).forEach { assertEquals("$it عمليات رفع جارية", UploadWords.AR.transfers(it)) }
    listOf(11, 32, 99, 100, 101, 102, 111).forEach { assertEquals("$it عملية رفع جارية", UploadWords.AR.transfers(it)) }
  }
  @Test fun aPhoneIsAskedForItsLanguagesInTheirOrder() {
    assertEquals(UploadWords.VI, UploadWords.of(listOf("de-DE", "vi-VN", "ar-EG")))
    assertEquals(UploadWords.AR, UploadWords.of(listOf("ar_EG", "en-US")))
    assertEquals(UploadWords.EN, UploadWords.of(listOf("de-DE", "", "video")))
    assertEquals(UploadWords.EN, UploadWords.of(emptyList()))
    assertEquals(listOf(UploadWords.ES, UploadWords.PT, UploadWords.PT, UploadWords.FR, UploadWords.JA, UploadWords.TH), listOf("es-419", "pt-BR", "pt_PT", "fr-CA", "ja-JP", "th-TH").map { UploadWords.of(listOf(it, "vi-VN")) })
  }
  @Test fun chineseIsSimplifiedAndTraditionalIsAnotherLanguage() {
    listOf("zh", "zh-CN", "zh-Hans-CN", "zh-SG", "zh_Hans_HK").forEach { assertEquals(it, UploadWords.ZH, UploadWords.of(listOf(it, "vi-VN"))) }
    listOf("zh-Hant-TW", "zh-TW", "zh-HK", "zh_MO", "zh-Hant").forEach { assertEquals(it, UploadWords.VI, UploadWords.of(listOf(it, "vi-VN"))) }
    assertEquals(UploadWords.KO, UploadWords.of(listOf("ko-KR", "en-US")))
  }
}
