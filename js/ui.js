import { h, render, Fragment } from "../assets/vendor/preact.mjs";
import {
  useState,
  useEffect,
  useMemo,
  useRef,
  useCallback
} from "../assets/vendor/hooks.mjs";
import htm from "../assets/vendor/htm.mjs";

export const html = htm.bind(h);
export {
  h,
  render,
  Fragment,
  useState,
  useEffect,
  useMemo,
  useRef,
  useCallback
};
