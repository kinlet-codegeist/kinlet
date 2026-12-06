import { ErrorNotice, projectError } from "./components/ErrorNotice";
import "@fontsource-variable/inter";
import React from "react";
import ReactDOM from "react-dom/client";
import App from "./App";
import { HashRouter } from "react-router-dom";
import { IssueAgentReview } from "./screens/IssueAgentReview";
import { ErrorBoundary } from "./components/ErrorBoundary";
import { initializeRuntime, runtime } from "./platform/runtime";
import "./styles/app.css";
import "./styles/project.css";

const root = ReactDOM.createRoot(document.getElementById("root")!);
root.render(
  <main className="app-error" aria-live="polite">
    <h1>Loading Kinlet</h1>
  </main>,
);

initializeRuntime()
  .then(() => {
    if (runtime.openReviews && !window.location.hash)
      window.history.replaceState(null, "", "#/jira?view=project-reviews");
    root.render(
      <React.StrictMode>
        <ErrorBoundary>
          {runtime.issueId ? (
            <HashRouter>
              <IssueAgentReview issueId={runtime.issueId} />
            </HashRouter>
          ) : (
            <App />
          )}
        </ErrorBoundary>
      </React.StrictMode>,
    );
  })
  .catch((error: unknown) => {
    root.render(
      <main className="app-error" role="alert">
        <h1>Couldn’t open Kinlet in Jira</h1>
        <p>
          <ErrorNotice error={projectError(error, "connect to Jira")} />
        </p>
        <p>Reopen Kinlet from your Jira project, or retry the connection.</p>
        <button
          className="button button-primary"
          onClick={() => window.location.reload()}
        >
          Retry connection
        </button>
      </main>,
    );
  });
