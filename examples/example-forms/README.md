# example-forms

The project and the application that the [Forms tutorial](https://featurevisor.com/docs/tutorials/forms/) builds, as they are after its last chapter.

- `schemas/` holds the forms: `signUp`, `checkout`, `teamInvites`, `profile` and `companySettings`, with the `address`, `payment`, `email` and `country` schemas they share.
- `variables/`, `features/`, `segments/` and `attributes/` are what their rules read.
- `tests/schemas/` holds a spec for each form the tutorial tests.
- `targets/` delivers the forms to the web app, to its bundle and to the server.
- `shop/` is the React application, with a page for each form. The tutorial shows one form at a time in `App.jsx`, and this one switches between them.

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
