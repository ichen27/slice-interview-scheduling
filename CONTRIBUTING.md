# Contributing

Thank you for looking. Bug reports, questions and pull requests are welcome.

## Reporting a problem

Open an [issue](https://github.com/ichen27/slice-interview-scheduling/issues) and say:

- what you did, what you expected and what happened;
- for a reply that was read wrongly, the form that was filed to `reply_file` and the result, with the people replaced by invented ones;
- for a screen, the window's width and a screenshot if you can.

Please never put a real candidate's name, address or words in an issue. Use invented people at example.com.

If you have found a way to see or change something without the permission for it, write to the repository's owner privately through GitHub rather than opening an issue.

## Making a change

1. Fork the repository and make a branch.
2. `npm ci`, then `npm run dev` to see the app, as the README describes.
3. Make the change, with a test for any behaviour you add or fix. Tests sit in `tests/`, one file per part of the server.
4. Run `bash ci/run.sh`. It must pass.
5. For a change to a screen, look at it at desktop width and at 390 px, and use it with the keyboard alone.
6. Open a pull request that says what changed and how you checked it.

`AGENTS.md` describes how the code is arranged and the rules that are easy to break.

By contributing you agree that your contribution is licensed under the [MIT License](LICENSE).
