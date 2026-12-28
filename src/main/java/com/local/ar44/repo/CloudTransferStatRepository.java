package com.local.ar44.repo;

import com.local.ar44.dto.CloudTransferStat;
import org.springframework.data.jpa.repository.JpaRepository;

import java.time.LocalDateTime;
import java.util.Optional;

public interface CloudTransferStatRepository extends JpaRepository<CloudTransferStat, Long> {
    Optional<CloudTransferStat> findByHourAtAndUploadAndAccount(LocalDateTime hourAt, boolean upload, int account);
}
