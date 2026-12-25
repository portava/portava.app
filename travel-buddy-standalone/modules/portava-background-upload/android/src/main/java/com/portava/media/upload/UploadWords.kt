package com.portava.media.upload

/**
 * The words of the upload notice, in the languages of the app (src/i18n/locales.ts). Not Android string resources:
 * the app can be in another language than the phone, and tests/run-android-fixtures.py compiles this folder without
 * any resources.
 */
internal enum class UploadWords(val channel: String, val title: String, val cancel: String) {
  EN("Media uploads", "Uploading media", "Cancel") {
    override fun transfers(count: Int) = if (count == 1) "1 transfer in progress" else "$count transfers in progress"
  },
  VI("Tải ảnh và video lên", "Đang tải ảnh và video lên", "Hủy") {
    override fun transfers(count: Int) = "Đang có $count lượt tải lên"
  },
  AR("رفع الوسائط", "جارٍ رفع الوسائط", "إلغاء") {
    // The Arabic plural rule, as in src/i18n/plural.ts: 11 to 99 and the round hundreds happen to be written alike.
    override fun transfers(count: Int) = when {
      count == 0 -> "لا توجد عمليات رفع جارية"
      count == 1 -> "عملية رفع واحدة جارية"
      count == 2 -> "عمليتا رفع جاريتان"
      count % 100 in 3..10 -> "$count عمليات رفع جارية"
      else -> "$count عملية رفع جارية"
    }
  },
  KO("사진과 동영상 업로드", "사진과 동영상 올리는 중", "취소") {
    override fun transfers(count: Int) = "${count}건 올리는 중"
  },
  /** Simplified Chinese. */
  ZH("上传照片和视频", "正在上传照片和视频", "取消") {
    override fun transfers(count: Int) = "正在进行 $count 项上传"
  };

  abstract fun transfers(count: Int): String

  companion object {
    /** The first of these languages that the app comes in: "vi-VN" is VI. English when none is. */
    fun of(tags: List<String>): UploadWords =
      tags.firstNotNullOfOrNull { tag -> entries.find { it.name.equals(tag.split('-', '_')[0], ignoreCase = true) && !(it == ZH && isTraditional(tag)) } } ?: EN

    /** "zh-Hant-TW", "zh-HK": Traditional Chinese is written another way and is none of our languages. As localeOf() in src/i18n/locales.ts. */
    private fun isTraditional(tag: String): Boolean {
      val parts = tag.lowercase().split('-', '_')
      return "hans" !in parts && parts.any { it in setOf("hant", "tw", "hk", "mo") }
    }
  }
}
