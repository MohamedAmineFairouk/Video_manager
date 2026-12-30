package com.local.ar44.repo;

import com.local.ar44.dto.VideoWatchLog;
import org.springframework.data.jpa.repository.JpaRepository;
import org.springframework.stereotype.Repository;

@Repository
public interface VideoWatchLogRepository extends JpaRepository<VideoWatchLog, Long> {
    /** { videoId, date } de chaque vue */
    @org.springframework.data.jpa.repository.Query("select w.videoId, w.watchedAt from VideoWatchLog w where w.videoId is not null")
    java.util.List<Object[]> viewDates();

    java.util.List<VideoWatchLog> findByVideoId(Long videoId);

    void deleteByVideoId(Long videoId);
}
