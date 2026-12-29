package com.local.ar44.service;

import com.local.ar44.dto.Creator;
import com.local.ar44.dto.Tag;
import com.local.ar44.dto.Video;
import com.local.ar44.dto.VideoResponse;
import com.local.ar44.repo.TempDownloadRepository;
import com.local.ar44.repo.VideoWatchLogRepository;
import org.springframework.stereotype.Component;

import java.net.URLEncoder;
import java.nio.charset.StandardCharsets;
import java.util.List;

@Component
public class VideoResponseMapper {

    private final VideoWatchLogRepository videoWatchLogRepository;
    private final TempDownloadRepository tempDownloads;

    public VideoResponseMapper(VideoWatchLogRepository videoWatchLogRepository, TempDownloadRepository tempDownloads) {
        this.tempDownloads = tempDownloads;
        this.videoWatchLogRepository = videoWatchLogRepository;
    }

    public VideoResponse toResponse(Video video) {
        String fileName = video.getFileName();
        if (fileName == null || fileName.isEmpty()) {
            fileName = video.getTitle();
        }

        VideoResponse response = new VideoResponse();
        response.setId(video.getId());
        response.setTitle(video.getTitle());
        response.setFileName(fileName);
        response.setDurationMs(video.getDurationMs());
        response.setCreators(
                video.getCreators() == null ? List.of() :
                        video.getCreators().stream()
                                .map(Creator::getName)
                                .sorted()
                                .toList()
        );
        response.setTags(
                video.getTags() == null ? List.of() :
                        video.getTags().stream()
                                .map(Tag::getName)
                                .sorted()
                                .toList()
        );
        response.setFavorite(video.getFavorite());
        response.setSourceIndex(video.getSourceIndex());
        response.setUrl("/api/videos/file?fileName=" + URLEncoder.encode(fileName, StandardCharsets.UTF_8));
        response.setFavoriteOrder(video.getFavoriteOrder());
        response.setArchived(video.getArchived());
        response.setViewCount(videoWatchLogRepository.countByVideoId(video.getId()));
        response.setComment(video.getComment());
        response.setExported(Boolean.TRUE.equals(video.getExported()));
        response.setCloud(video.isInCloud());
        response.setStreamable(video.isInCloud() && CloudAccounts.isS3(video.cloudSlot()));
        response.setTemporary(video.isInCloud() && !Boolean.TRUE.equals(video.getExported())
                && tempDownloads.existsByVideoIdAndReleasedFalse(video.getId()));
        response.setLastWatchedAt(video.getLastWatchedAt());
        return response;
    }
}
