"use client";
import { useId, useSyncExternalStore } from "react";
import styles from "./ChristmasTrim.module.css";

const subscribe = () => () => {};
const serverSnapshot = () => false;

function isChristmasSeason() {
  const today = new Date();
  return today.getMonth() === 11 || (today.getMonth() === 10 && today.getDate() >= 26);
}

function useSeason() {
  return useSyncExternalStore(subscribe, isChristmasSeason, serverSnapshot);
}

export function SeasonalText({ children }: { children: string }) {
  const visible = useSeason();
  return visible ? <span className={styles.lettering}>{children}</span> : <>{children}</>;
}

export default function ChristmasCap() {
  const id = useId();
  const visible = useSeason();
  if (!visible) return null;
  return (
    <svg aria-hidden="true" focusable="false" viewBox="0 0 90 53" className={styles.cap}>
      <defs>
        <linearGradient id={id + "velvet"} x2=".9" y2=".7">
          <stop stopColor="#710d24" />
          <stop offset=".32" stopColor="#d9434d" />
          <stop offset=".58" stopColor="#ac1e33" />
          <stop offset=".8" stopColor="#771329" />
          <stop offset="1" stopColor="#b62e40" />
        </linearGradient>
        <linearGradient id={id + "fur"} x2=".1" y2="1">
          <stop stopColor="#fffdf7" />
          <stop offset=".56" stopColor="#f9f3e8" />
          <stop offset="1" stopColor="#c9bdaa" />
        </linearGradient>
        <radialGradient id={id + "pom"} cx=".36" cy=".28" r=".8">
          <stop stopColor="#fffefa" />
          <stop offset=".58" stopColor="#f5efe3" />
          <stop offset="1" stopColor="#bbb0a0" />
        </radialGradient>
      </defs>
      <path fill={`url(#${id}velvet)`} d="M6 38C12 24 23 7 43 4 60 1 72 9 83 27l-7 5c-5-8-10-13-17-15 3 5 6 12 6 18Z" />
      <path fill="#600d22" opacity=".4" d="M45 11q15-1 25 12l-11-6 5 12q-7-13-19-18Z" />
      <path fill={`url(#${id}fur)`} d="M6 33q25-7 55-5 6 0 7 6t-5 8q-28-2-54 6-6 2-7-5t4-10Z" />
      <circle cx="80" cy="31" r="8" fill={`url(#${id}pom)`} />
    </svg>
  );
}
