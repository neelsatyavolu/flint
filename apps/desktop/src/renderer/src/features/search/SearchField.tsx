import { useEffect, useId, useRef, useState, type KeyboardEvent } from "react";
import { History, Search, X } from "lucide-react";
import clsx from "clsx";
import type { Address } from "@flint/core";
import { flint } from "../../lib/api";
import { Input, IconButton } from "../../ui";
import { navStore, useNav } from "../../state/nav";
import { applyHint, personHints, personPrefix, recentHints, rememberSearch, searchHints } from "../../state/searchHints";
import styles from "./SearchField.module.css";

export const SEARCH_DEBOUNCE_MS = 150;
const MAX_HINTS = 8;
const PEOPLE_DEBOUNCE_MS = 80;

/** Search row under the list header. Types are debounced into the nav store; operator hints sit below the field. */
export function SearchField() {
  const stored = useNav((s) => s.search);
  const asked = useNav((s) => s.searchAsked);
  const [text, setText] = useState(stored);
  // A search set elsewhere (a "Show them" link, a person card) replaces the typed text, or the debounce below would write the old text back.
  const [seen, setSeen] = useState(stored);
  if (stored !== seen) {
    setSeen(stored);
    setText(stored);
  }
  const [focused, setFocused] = useState(true);
  const [active, setActive] = useState(0);
  const ref = useRef<HTMLInputElement>(null);

  useEffect(() => {
    ref.current?.focus();
    ref.current?.select();
  }, [asked]);

  useEffect(() => {
    if (text === stored) return;
    const t = setTimeout(() => navStore.getState().setSearch(text), SEARCH_DEBOUNCE_MS);
    return () => clearTimeout(t);
  }, [text, stored]);

  const listId = useId();
  const optionId = (i: number) => `${listId}-${i}`;
  // Only the hints on screen, so arrow keys and aria-activedescendant never point at a hidden one.
  const prefix = personPrefix(text);
  const [people, setPeople] = useState<Address[]>([]);
  useEffect(() => {
    if (!prefix) return setPeople([]);
    let live = true;
    const t = setTimeout(() => void flint.suggestContacts(prefix, 6).then((list) => live && setPeople(list.map((c) => ({ name: c.name, address: c.email }))), () => live && setPeople([])), PEOPLE_DEBOUNCE_MS);
    return () => { live = false; clearTimeout(t); };
  }, [prefix]);
  // Opening a result means the search was a good one.
  const opened = useNav((s) => s.openId !== null);
  useEffect(() => { if (opened) rememberSearch(navStore.getState().search); }, [opened]);
  const hints = (!focused ? [] : prefix ? personHints(text, people) : [...(text === "" ? recentHints() : []), ...searchHints(text)]).slice(0, MAX_HINTS);
  const clamped = Math.min(active, Math.max(0, hints.length - 1));
  const showing = hints.length > 0;

  const pick = (i: number) => {
    const hint = hints[i];
    if (!hint) return;
    setText(applyHint(text, hint));
    setActive(0);
    ref.current?.focus();
  };

  const onKeyDown = (e: KeyboardEvent) => {
    if (e.key === "Escape") {
      e.preventDefault();
      navStore.getState().closeSearch();
      requestAnimationFrame(() => document.querySelector<HTMLElement>('[role="listbox"][aria-label="Conversations"]')?.focus({ preventScroll: true }));
    } else if (e.key === "ArrowDown" && hints.length) {
      e.preventDefault();
      setActive((clamped + 1) % hints.length);
    } else if (e.key === "ArrowUp" && hints.length) {
      e.preventDefault();
      setActive((clamped - 1 + hints.length) % hints.length);
    } else if (e.key === "Tab" && hints.length && !e.shiftKey) {
      e.preventDefault();
      pick(clamped);
    } else if (e.key === "Enter") {
      if (hints.length && active > 0) {
        e.preventDefault();
        pick(clamped);
      } else {
        navStore.getState().setSearch(text);
        rememberSearch(text);
      }
    }
  };

  return (
    <div className={styles.wrap}>
      <div className={styles.field}>
        <Search size={14} strokeWidth={1.5} className={styles.icon} />
        <Input
          ref={ref}
          className={styles.input}
          value={text}
          placeholder="Search mail"
          aria-label="Search mail"
          role={showing ? "combobox" : undefined}
          aria-expanded={showing ? true : undefined}
          aria-autocomplete={showing ? "list" : undefined}
          aria-controls={showing ? listId : undefined}
          aria-activedescendant={showing ? optionId(clamped) : undefined}
          onChange={(e) => setText(e.target.value)}
          onFocus={() => setFocused(true)}
          onBlur={() => setTimeout(() => setFocused(false), 120)}
          onKeyDown={onKeyDown}
        />
        <IconButton className={styles.clear} size={24} label="Close search" shortcut="Escape" onClick={() => navStore.getState().closeSearch()}>
          <X size={14} strokeWidth={1.5} />
        </IconButton>
      </div>
      {showing ? (
        <div id={listId} className={styles.hints} role="listbox" aria-label="Search suggestions">
          {hints.map((h, i) => (
            <button key={`${h.kind ?? ""}${h.token}`} id={optionId(i)} type="button" role="option" tabIndex={-1} aria-selected={i === clamped} className={clsx(styles.hint, i === clamped && styles.hintOn)} onMouseDown={(e) => e.preventDefault()} onClick={() => pick(i)}>
              {h.kind === "recent" ? <History size={13} strokeWidth={1.6} className={styles.recent} aria-hidden /> : null}
              <span className={clsx(h.kind === "recent" ? "t-body" : "t-data", styles.token)}>{h.token}</span>
              <span className={clsx("t-body", styles.desc)}>{h.description}</span>
            </button>
          ))}
        </div>
      ) : null}
    </div>
  );
}
