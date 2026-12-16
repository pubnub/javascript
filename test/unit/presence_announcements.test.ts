import { expect } from 'chai';

import {
  AnnouncementSender,
  AnnouncementTarget,
  PresenceAnnouncements,
} from '../../src/core/components/presence-announcements';

/**
 * Sender which records each request and lets the test complete it.
 */
function recordingSender() {
  const sent: Array<AnnouncementTarget & { done: () => void }> = [];
  const send: AnnouncementSender = (target, done) => sent.push({ ...target, done });

  return { sent, send };
}

describe('PresenceAnnouncements', () => {
  let announcements: PresenceAnnouncements;

  beforeEach(() => {
    announcements = new PresenceAnnouncements();
  });

  describe('heartbeat supersedes pending leave', () => {
    it('should cancel a leave which fully overlaps', () => {
      const leave = recordingSender();
      announcements.announceLeave(['a'], ['g'], leave.send);

      announcements.announceHeartbeat(['a', 'b'], ['g']);

      expect(leave.sent).to.have.lengthOf(1);
      expect(leave.sent[0].abortSignal.aborted).to.equal(true);
    });

    it('should replace a partially overlapping leave with one for the remaining channels and groups', () => {
      const leave = recordingSender();
      announcements.announceLeave(['keep', 'drop'], ['group-keep', 'group-drop'], leave.send);

      announcements.announceHeartbeat(['keep'], ['group-keep']);

      expect(leave.sent).to.have.lengthOf(2);
      expect(leave.sent[0].abortSignal.aborted).to.equal(true);
      expect(leave.sent[1].channels).to.deep.equal(['drop']);
      expect(leave.sent[1].groups).to.deep.equal(['group-drop']);
      expect(leave.sent[1].retry).to.equal(true);
      expect(leave.sent[1].abortSignal.aborted).to.equal(false);
    });

    it('should keep a leave which does not overlap', () => {
      const leave = recordingSender();
      announcements.announceLeave(['a'], [], leave.send);

      announcements.announceHeartbeat(['b'], ['a']);

      expect(leave.sent).to.have.lengthOf(1);
      expect(leave.sent[0].abortSignal.aborted).to.equal(false);
    });

    it('should not supersede a leave which already completed', () => {
      const leave = recordingSender();
      announcements.announceLeave(['a'], [], leave.send);
      leave.sent[0].done();

      announcements.announceHeartbeat(['a'], []);

      expect(leave.sent[0].abortSignal.aborted).to.equal(false);
    });

    it('should not supersede pending one-time heartbeats', () => {
      const heartbeat = recordingSender();
      announcements.announceHeartbeat(['a'], [], heartbeat.send);

      announcements.announceHeartbeat(['a'], []);

      expect(heartbeat.sent[0].abortSignal.aborted).to.equal(false);
    });
  });

  describe('leave supersedes pending one-time heartbeat', () => {
    it('should cancel a heartbeat which fully overlaps', () => {
      const heartbeat = recordingSender();
      const leave = recordingSender();
      announcements.announceHeartbeat(['a'], [], heartbeat.send);

      announcements.announceLeave(['a'], [], leave.send);

      expect(heartbeat.sent).to.have.lengthOf(1);
      expect(heartbeat.sent[0].abortSignal.aborted).to.equal(true);
      expect(leave.sent).to.have.lengthOf(1);
    });

    it('should replace a partially overlapping heartbeat with one for the remaining channels', () => {
      const heartbeat = recordingSender();
      announcements.announceHeartbeat(['a', 'b'], [], heartbeat.send);

      announcements.announceLeave(['a'], [], recordingSender().send);

      expect(heartbeat.sent).to.have.lengthOf(2);
      expect(heartbeat.sent[0].abortSignal.aborted).to.equal(true);
      expect(heartbeat.sent[1].channels).to.deep.equal(['b']);
      expect(heartbeat.sent[1].abortSignal.aborted).to.equal(false);
    });

    it('should keep a heartbeat which does not overlap', () => {
      const heartbeat = recordingSender();
      announcements.announceHeartbeat(['a'], [], heartbeat.send);

      announcements.announceLeave(['b'], [], recordingSender().send);

      expect(heartbeat.sent).to.have.lengthOf(1);
      expect(heartbeat.sent[0].abortSignal.aborted).to.equal(false);
    });
  });

  it('should cancel pending one-time heartbeats without replacing them', () => {
    const heartbeat = recordingSender();
    const leave = recordingSender();
    announcements.announceHeartbeat(['a'], [], heartbeat.send);
    announcements.announceLeave(['b'], [], leave.send);

    announcements.cancelHeartbeats();

    expect(heartbeat.sent).to.have.lengthOf(1);
    expect(heartbeat.sent[0].abortSignal.aborted).to.equal(true);
    expect(leave.sent[0].abortSignal.aborted).to.equal(false);
  });

  describe('finalizeLeaves', () => {
    it('should send pending leaves once more without retries', () => {
      const leave = recordingSender();
      announcements.announceLeave(['a'], ['g'], leave.send);

      announcements.finalizeLeaves();

      expect(leave.sent).to.have.lengthOf(2);
      expect(leave.sent[0].abortSignal.aborted).to.equal(true);
      expect(leave.sent[1]).to.include({ retry: false });
      expect(leave.sent[1].channels).to.deep.equal(['a']);
      expect(leave.sent[1].groups).to.deep.equal(['g']);
    });

    it('should send later leaves without retries until presence is announced again', () => {
      const leave = recordingSender();
      announcements.finalizeLeaves();

      announcements.announceLeave(['a'], [], leave.send);
      announcements.announceHeartbeat(['b'], []);
      announcements.announceLeave(['b'], [], leave.send);

      expect(leave.sent.map(({ retry }) => retry)).to.deep.equal([false, true]);
    });

    it('should keep no retries for the remainder of a superseded leave', () => {
      const leave = recordingSender();
      announcements.finalizeLeaves();
      announcements.announceLeave(['keep', 'drop'], [], leave.send);

      announcements.announceHeartbeat(['keep'], []);

      expect(leave.sent).to.have.lengthOf(2);
      expect(leave.sent[1].channels).to.deep.equal(['drop']);
      expect(leave.sent[1].retry).to.equal(false);
    });

    it('should not resend leaves which already have no retries', () => {
      const leave = recordingSender();
      announcements.finalizeLeaves();
      announcements.announceLeave(['a'], [], leave.send);

      announcements.finalizeLeaves();

      expect(leave.sent).to.have.lengthOf(1);
      expect(leave.sent[0].abortSignal.aborted).to.equal(false);
    });
  });

  it('should not track an announcement for empty channels and groups', () => {
    const leave = recordingSender();

    announcements.announceLeave([], [], leave.send);

    expect(leave.sent).to.have.lengthOf(0);
  });

  it('should stop tracking an announcement whose sender throws', () => {
    let leaveCalls = 0;
    announcements.announceLeave(['keep', 'drop'], [], () => {
      leaveCalls += 1;
      throw new Error('send failed');
    });

    announcements.announceHeartbeat(['keep'], []);

    // The failed leave isn't pending, so no remainder is sent for it.
    expect(leaveCalls).to.equal(1);
  });
});
