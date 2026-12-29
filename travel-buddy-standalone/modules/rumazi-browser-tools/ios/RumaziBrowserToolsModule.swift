import ExpoModulesCore
import WebKit

private let visibleText = """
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
"""

private func renderer(_ root: UIView) -> WKWebView? {
  if let page = root as? WKWebView { return page }
  for child in root.subviews {
    if let found = renderer(child) { return found }
  }
  return nil
}

final class BrowserControl: ExpoView {
  func excerpt(_ expected: String, _ promise: Promise) {
    guard let container = superview, let page = renderer(container),
          expected.hasPrefix("https://"), page.url?.absoluteString == expected else {
      promise.resolve("")
      return
    }
    page.evaluateJavaScript(visibleText, in: nil, in: .defaultClient) { [weak self, weak page] result in
      guard self?.window != nil, page?.url?.absoluteString == expected,
            case let .success(value) = result, let text = value as? String else {
        promise.resolve("")
        return
      }
      promise.resolve(String(text.prefix(1200)))
    }
  }
}

public final class RumaziBrowserToolsModule: Module {
  public func definition() -> ModuleDefinition {
    Name("RumaziBrowserTools")
    View(BrowserControl.self) {
      AsyncFunction("excerpt") { (view: BrowserControl, url: String, promise: Promise) in
        view.excerpt(url, promise)
      }
    }
  }
}
