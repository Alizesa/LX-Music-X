// A periodic read is not a request to start a player. Do not queue it on service binding.
module.exports = [
  ['module/MusicModule.java', '    private MusicBinder binder;', '    private volatile MusicBinder binder;'],
  ['module/MusicModule.java', `    public void getPosition(final Promise callback) {
        waitForConnection(() -> {
            long position = binder.getPlayback().getPosition();

            if(position == C.INDEX_UNSET) {
                callback.reject("unknown", "Unknown position");
            } else {
                callback.resolve((int) position);
            }
        });
    }`, `    public void getPosition(final Promise callback) {
        final MusicBinder connection = binder;
        if (connection == null) {
            callback.resolve(0);
            return;
        }
        // Schedule on the UI handler, not the service handler whose callbacks are removed
        // on teardown. A read already posted when the service stops must still settle.
        com.facebook.react.bridge.UiThreadUtil.runOnUiThread(() -> {
            try {
                long position = connection == binder ? connection.getPositionIfReady() : 0;
                callback.resolve((int) Math.max(0, position));
            } catch (RuntimeException error) {
                callback.reject("position_unavailable", error);
            }
        });
    }`],
  ['service/MusicBinder.java', '    public ExoPlayback getPlayback() {', `    public long getPositionIfReady() {
        // Called on the main thread. Never recreate a player just to read its position.
        if (service.manager != manager || service.handler == null) return 0;
        ExoPlayback playback = manager.getPlayback();
        return playback == null ? 0 : playback.getPosition();
    }

    public ExoPlayback getPlayback() {`],
]
