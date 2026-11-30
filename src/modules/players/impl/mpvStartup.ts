import { StartupPhase } from '../types';

export class MpvStartup {
    private itemGuid: string | null = null;
    private over = false;
    private phase: StartupPhase | null = null;
    private openedAtResumePositionItemGuid: string | null = null;

    constructor(private readonly onPhase: (phase: StartupPhase) => void) {}

    startsAt(itemGuid: string | null): void {
        this.itemGuid = itemGuid;
        this.over ||= itemGuid === null;
    }

    mpvReady(): void {
        if (this.phase === null) {
            this.reach(StartupPhase.MPV_READY);
        }
    }

    openingAtResumePosition(itemGuid: string): void {
        this.openedAtResumePositionItemGuid = itemGuid;
    }

    consumeOpenedAtResumePosition(itemGuid: string): boolean {
        const opened = itemGuid === this.openedAtResumePositionItemGuid;
        this.openedAtResumePositionItemGuid = null;
        return opened;
    }

    itemLoading(itemGuid: string): void {
        if (itemGuid !== this.itemGuid) {
            this.over = true;
            return;
        }
        if (this.phase === StartupPhase.MPV_READY) {
            this.reach(StartupPhase.ITEM_LOADING);
        }
    }

    firstFrame(): void {
        if (this.phase === StartupPhase.ITEM_LOADING) {
            this.reach(StartupPhase.FIRST_FRAME);
        }
    }

    playing(): void {
        if (this.phase === StartupPhase.ITEM_LOADING || this.phase === StartupPhase.FIRST_FRAME) {
            this.reach(StartupPhase.PLAYING);
        }
    }

    private reach(phase: StartupPhase): void {
        if (this.over) {
            return;
        }
        this.phase = phase;
        this.over = phase === StartupPhase.PLAYING;
        this.onPhase(phase);
    }
}
