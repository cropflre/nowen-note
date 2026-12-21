import { EmojiSuggestionList } from "../EmojiSuggestionList";
import { ReactRenderer } from "@tiptap/react";

export function createEmojiSuggestionRenderer() {
  let component: ReactRenderer | null = null
  let popup: HTMLDivElement | null = null
  const close = () => {
    popup?.remove()
    component?.destroy()
    popup = null
    component = null
  }

  const updatePosition = (
    clientRect: (() => DOMRect | null) | null | undefined
  ) => {
    if (!popup || !clientRect) return
    const rect = clientRect()
    if (!rect) return
    popup.style.left = `${Math.max(8, Math.min(rect.left, window.innerWidth - popup.offsetWidth - 8))}px`
    popup.style.top = `${Math.max(8, Math.min(rect.bottom + 6, window.innerHeight - popup.offsetHeight - 8))}px`
  }

  return {
    onStart: (props: any) => {
      component = new ReactRenderer(EmojiSuggestionList, {
        props,
        editor: props.editor,
      })
      popup = document.createElement('div')
      popup.className = 'emoji-suggestion-popup'
      popup.style.position = 'fixed'
      popup.style.zIndex = '60'
      popup.appendChild(component.element)
      document.body.appendChild(popup)
      updatePosition(props.clientRect)
    },
    onUpdate: (props: any) => {
      component?.updateProps(props)
      updatePosition(props.clientRect)
    },
    onKeyDown: (props: any) => {
      if (props.event.key === 'Escape') {
        close()
        return true
      }
      return (component?.ref as any)?.onKeyDown(props) ?? false
    },
    onExit: () => {
      close()
    },
  }
}
