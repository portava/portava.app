package com.rumazi.browser

import android.content.Context
import android.view.View
import android.view.ViewGroup
import android.view.WindowManager
import android.webkit.WebView
import expo.modules.kotlin.AppContext
import expo.modules.kotlin.Promise
import expo.modules.kotlin.modules.Module
import expo.modules.kotlin.modules.ModuleDefinition
import expo.modules.kotlin.views.ExpoView
import org.json.JSONTokener

private val visibleText = """
(() => {
  const walker = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);
  let text = '', n = 0;
  while (walker.nextNode() && text.length < 1200 && ++n <= 4000) {
    const node = walker.currentNode, el = node.parentElement;
    if (!el || el.closest('script,style,template,noscript,input,select,textarea,form,button,[contenteditable],[hidden],[aria-hidden=true],[role=textbox]')) continue;
    const r = el.getBoundingClientRect();
    if (!r.width || !r.height || r.bottom < 0 || r.top > innerHeight || r.right < 0 || r.left > innerWidth || getComputedStyle(el).visibility !== 'visible') continue;
    const chunk = node.textContent.trim().slice(0,1200);
    if (chunk) text += chunk + ' ';
  }
  return text.slice(0,1200).trim();
})()
""".trimIndent()

private fun renderer(node: View): WebView? {
  if (node is WebView) return node
  if (node is ViewGroup) for (i in 0 until node.childCount) renderer(node.getChildAt(i))?.let { return it }
  return null
}

class BrowserControl(context: Context, appContext: AppContext) : ExpoView(context, appContext) {
  private var savedFlags: Int? = null
  fun minimize(value: Boolean): Boolean {
    // Only the React Native dialog containing this page. Never disable the activity.
    val decor = rootView
    val activity = appContext.currentActivity ?: return false
    if (decor === activity.window.decorView || !isAttachedToWindow) return false
    val params = decor.layoutParams as? WindowManager.LayoutParams ?: return false
    val mask = WindowManager.LayoutParams.FLAG_NOT_TOUCHABLE or WindowManager.LayoutParams.FLAG_NOT_FOCUSABLE
    if (value && savedFlags == null) savedFlags = params.flags and mask
    val before = params.flags
    params.flags = (params.flags and mask.inv()) or (if (value) mask else (savedFlags ?: 0))
    return try {
      activity.windowManager.updateViewLayout(decor, params)
      if (!value) savedFlags = null
      true
    } catch (_: RuntimeException) {
      params.flags = before
      false
    }
  }
  fun excerpt(expected: String, result: Promise) {
    val page = (parent as? ViewGroup)?.let { renderer(it) }
    if (page == null || page.url != expected || !expected.startsWith("https://")) {
      result.resolve(""); return
    }
    page.evaluateJavascript(visibleText) { json ->
      val text = runCatching { JSONTokener(json).nextValue() as? String }.getOrNull()
      result.resolve(if (isAttachedToWindow && page.url == expected) text.orEmpty().take(1200) else "")
    }
  }
}

class RumaziBrowserToolsModule : Module() {
  override fun definition() = ModuleDefinition {
    Name("RumaziBrowserTools")
    View(BrowserControl::class) {
      AsyncFunction("setMinimized") { view: BrowserControl, value: Boolean -> view.minimize(value) }
      AsyncFunction("excerpt") { view: BrowserControl, expected: String, promise: Promise -> view.excerpt(expected, promise) }
    }
  }
}
