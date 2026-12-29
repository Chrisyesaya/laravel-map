<?php
namespace App\Repositories;

use App\Models\Pet;

class PetRepository
{
    public function find(?string $text, ?int $branch)
    {
        $query = Pet::search($text);
        $this->limitTo($query, $branch);

        return $query->withCount('visits')->get(['id', 'name', 'owner_id']);
    }

    private function limitTo($query, ?int $branch): void
    {
        if ($branch) {
            $query->ofBranch($branch);
        }
    }
}
