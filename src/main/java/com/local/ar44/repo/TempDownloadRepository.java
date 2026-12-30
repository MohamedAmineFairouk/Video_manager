package com.local.ar44.repo;

import com.local.ar44.dto.TempDownload;
import org.springframework.data.jpa.repository.JpaRepository;
import org.springframework.data.jpa.repository.Modifying;
import org.springframework.data.jpa.repository.Query;
import org.springframework.data.repository.query.Param;
import org.springframework.transaction.annotation.Transactional;

import java.util.Collection;
import java.util.List;
import java.util.Optional;

public interface TempDownloadRepository extends JpaRepository<TempDownload, Long> {
    List<TempDownload> findByReleasedTrue();

    long countByReleasedTrue();

    Optional<TempDownload> findByVideoIdAndPlaylistId(Long videoId, Long playlistId);

    /** Lectures en cours (playlistId négatif) qui retiennent encore des vidéos. */
    @Query("select distinct t.playlistId from TempDownload t where t.playlistId < 0 and t.released = false")
    List<Long> openPlayers();

    @Query("select distinct t.videoId from TempDownload t where t.released = false")
    List<Long> heldVideoIds();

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

    /** Libère les vidéos que cette lecture n'a plus dans sa liste. */
    @Modifying
    @Transactional
    @Query("update TempDownload t set t.released = true where t.playlistId = :playlistId and t.released = false and t.videoId not in :kept")
    int releaseOthers(@Param("playlistId") Long playlistId, @Param("kept") Collection<Long> kept);
}
