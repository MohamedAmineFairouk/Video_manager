package com.local.ar44.service;

import com.local.ar44.dto.Creator;
import com.local.ar44.dto.Tag;
import com.local.ar44.dto.Video;
import com.local.ar44.dto.VideoResponse;
import com.local.ar44.repo.TempDownloadRepository;
import org.springframework.stereotype.Component;

import java.net.URLEncoder;
import java.nio.charset.StandardCharsets;
import java.util.Collection;
import java.util.HashSet;
import java.util.List;
import java.util.Set;

@Component
public class VideoResponseMapper {

    private final NoteService notes;
    private final TempDownloadRepository tempDownloads;

    public VideoResponseMapper(NoteService notes, TempDownloadRepository tempDownloads) {
        this.tempDownloads = tempDownloads;
        this.notes = notes;
    }

    public VideoResponse toResponse(Video video) {
        return toResponses(List.of(video)).get(0);
    }

    /** Les vues et les téléchargements temporaires sont lus une seule fois pour toute la liste. */
    public List<VideoResponse> toResponses(Collection<Video> videos) {
        NoteService.Views views = notes.views();
        Set<Long> temporary = new HashSet<>(tempDownloads.heldVideoIds());
        return videos.stream().map(v -> toResponse(v, views, temporary)).toList();
    }

    private VideoResponse toResponse(Video video, NoteService.Views views, Set<Long> temporary) {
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
        response.setSourceIndex(video.getSourceIndex());
        response.setUrl("/api/videos/file?fileName=" + URLEncoder.encode(fileName, StandardCharsets.UTF_8));
        response.setArchived(video.getArchived());
        response.setViewCount(views.of(video));
        response.setNote(views.note(video));
        response.setIpad(video.isOnIpad());
        response.setComment(video.getComment());
        response.setExported(Boolean.TRUE.equals(video.getExported()));
        response.setCloud(video.isInCloud());
        response.setStreamable(video.isInCloud() && CloudAccounts.isS3(video.cloudSlot()));
        response.setTemporary(video.isInCloud() && !Boolean.TRUE.equals(video.getExported())
                && temporary.contains(video.getId()));
        response.setLastWatchedAt(video.getLastWatchedAt());
        return response;
    }
}
