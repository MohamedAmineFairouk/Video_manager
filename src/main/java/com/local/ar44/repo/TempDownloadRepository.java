package com.local.ar44.repo;

import com.local.ar44.dto.TempDownload;
import org.springframework.data.jpa.repository.JpaRepository;
import org.springframework.data.jpa.repository.Modifying;
import org.springframework.data.jpa.repository.Query;
import org.springframework.data.repository.query.Param;
import org.springframework.transaction.annotation.Transactional;

import java.util.List;

public interface TempDownloadRepository extends JpaRepository<TempDownload, Long> {
    List<TempDownload> findByReleasedTrue();

    long countByReleasedTrue();

    boolean existsByVideoIdAndReleasedFalse(Long videoId);

    boolean existsByVideoIdAndPlaylistIdAndReleasedFalse(Long videoId, Long playlistId);

    @Transactional
    void deleteByVideoId(Long videoId);

    @Transactional
    void deleteByVideoIdAndReleasedTrue(Long videoId);

    @Modifying
    @Transactional
    @Query("update TempDownload t set t.released = true where t.playlistId = :playlistId")
    void release(@Param("playlistId") Long playlistId);
}
