let currentUser = null;

export function getLoggedUser() {
  return currentUser;
}

export function setLoggedUser(profile) {
  currentUser = profile;
}
