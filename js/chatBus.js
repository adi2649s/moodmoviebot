const state = {
  open: false,
  activeMovie: null
};

const listeners = new Set();

function emit() {
  const snapshot = { open: state.open, activeMovie: state.activeMovie };
  listeners.forEach((fn) => fn(snapshot));
}

export function getChatState() {
  return { open: state.open, activeMovie: state.activeMovie };
}

export function subscribeChat(fn) {
  listeners.add(fn);
  fn(getChatState());
  return () => listeners.delete(fn);
}

export function setActiveChatMovie(movieCtx) {
  state.activeMovie = movieCtx || null;
  emit();
}

export function openCinemaChat(movieCtx = null) {
  if (movieCtx) state.activeMovie = movieCtx;
  state.open = true;
  emit();
}

export function closeCinemaChat() {
  state.open = false;
  emit();
}

export function toggleCinemaChat() {
  state.open = !state.open;
  emit();
}
