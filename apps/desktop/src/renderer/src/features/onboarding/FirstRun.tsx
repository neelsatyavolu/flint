import { useState, type JSX, type ReactNode } from "react";
import { pickScene } from "../home/scene";
import { SCENES } from "../home/scenes";
import styles from "./onboarding.module.css";

/** The page before there is an inbox to show: words and controls on the left, a photo for this time of day on the right. */
export function FirstRun({ page, children }: { /** Changes when the content turns to another step. */ page: string; children: ReactNode }): JSX.Element {
  const [scene] = useState(() => pickScene(Date.now(), SCENES));
  return (
    <div className={styles.first}>
      <main className={styles.page}>
        <div className={`drag ${styles.bar}`} />
        <div key={page} className={styles.turn}>{children}</div>
      </main>
      {scene ? (
        <figure className={styles.photo} data-ink={scene.footInk}>
          <img src={scene.url} alt="" style={{ objectPosition: scene.focal }} />
          <figcaption>{scene.place}, by {scene.credit}</figcaption>
        </figure>
      ) : null}
    </div>
  );
}
