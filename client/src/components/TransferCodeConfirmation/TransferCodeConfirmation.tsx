import React from "react";
import { use_dialog_focus } from "../../shared/use_dialog_focus.ts";
import styles from "./TransferCodeConfirmation.module.css";

interface transfer_code_confirmation_props {
  device_name: string;
  code: string;
  on_proceed: () => void;
  on_cancel: () => void;
}

export const TransferCodeConfirmation: React.FC<
  transfer_code_confirmation_props
> = ({ device_name, code, on_proceed, on_cancel }) => {
  const dialog_ref = use_dialog_focus<HTMLDivElement>({
    on_escape: on_cancel,
    initial_focus: "[data-initial-focus]",
  });

  return (
    <div
      ref={dialog_ref}
      tabIndex={-1}
      className={styles.overlay}
      role="alertdialog"
      aria-modal="true"
      aria-labelledby="transfer-code-title"
      aria-describedby="transfer-code-description"
    >
      <div className={styles.card}>
        <h2 className={styles.title} id="transfer-code-title">
          Confirm transfer to {device_name}
        </h2>
        <p className={styles.description} id="transfer-code-description">
          This code will be shown on the receiving device. Proceed to send the
          request; the receiver must also proceed before files are transferred.
        </p>
        <strong className={styles.code} aria-label={`Transfer code ${code}`}>
          {code}
        </strong>
        <div className={styles.actions}>
          <button type="button" className={styles.cancel} onClick={on_cancel}>
            Cancel
          </button>
          <button
            type="button"
            data-initial-focus
            className={styles.proceed}
            onClick={on_proceed}
          >
            Proceed
          </button>
        </div>
      </div>
    </div>
  );
};
