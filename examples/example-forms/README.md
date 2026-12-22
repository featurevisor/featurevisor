# example-forms

The project and the application that the [Forms tutorial](https://featurevisor.com/docs/tutorials/forms/) builds, as they are after its last chapter.

- `schemas/` holds the forms: `signUp`, `checkout`, `teamInvites`, `profile` and `companySettings`, with the `address`, `payment`, `email` and `country` schemas they share.
- `variables/`, `features/`, `segments/` and `attributes/` are what their rules read.
- `tests/schemas/` holds specs for the rules of every form, the ones the tutorial writes and the rest. A spec cannot check an annotation, so where the sign up starts on Germany and which fields a role finds locked have none.
- `targets/` delivers the forms to the web app and to its bundle. `api` is the smaller datafile without annotations that the tutorial measures, and the example server reads the web one.
- `shop/` is the React application, with a page for each form. The tutorial shows one form at a time in `App.jsx`, and this one switches between them. Only the team invite is translated, so the language switch shows on its page.
- `shop/src/records.js` is the server code of one chapter that no page of the application calls.

Visit [https://featurevisor.com](https://featurevisor.com) for more information.

## Usage

```sh
npm install
npx featurevisor lint
npx featurevisor test
npx featurevisor build
```

Then run the application with the datafiles you built:

```sh
cd shop
npm install
npm run datafiles
npm run dev
```

Check that every translation key has words in each language, from the same folder:

```sh
npm run translations
```

The tutorial keeps the application beside the Featurevisor project, so its `scripts/checkTranslations.js` looks in `../featurevisor`. Here it looks in `..`.
