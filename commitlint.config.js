// Conventional commits: type(scope): subject — https://www.conventionalcommits.org
export default {
  extends: ["@commitlint/config-conventional"],
  rules: {
    // Subjects may start with a capitalised name ("Activity tab (5) …").
    "subject-case": [0],
  },
};
